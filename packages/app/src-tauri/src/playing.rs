//! Playing videos and sounds while they're still being fetched.
//!
//! In a browser the service worker does this (public/sw.js), but there are none on
//! `tauri://`, and WebKitGTK's player only reads from http. So the player gets an
//! address on this computer, and the window is asked for each part that's played.
//! The address has a random id, and stops working when the file is closed.
//!
//! WebKitGTK saves everything it can get to disk, however little is played. So each
//! answer stops a bit ahead of what's played, and goes on as the window says how far
//! that is.

use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use tauri::{ipc::Channel, State};

/// As much as the service worker asks for at once. By way of a server it's less.
const AT_ONCE: u64 = 4 * 1024 * 1024;
/// The window tries again by itself before this.
const ANSWER: Duration = Duration::from_secs(60);
const MAX_REQUEST: u64 = 16 * 1024;
/// What the player gets without playing any of it, from wherever it starts.
const AHEAD: u64 = 16 * 1024 * 1024;
/// How much further it may read than what's played.
const AHEAD_SECONDS: f64 = 20.0;
/// The most it gets at once after running out.
const MOST: u64 = 6 * AHEAD;
/// Without new data for this long, a player that waits isn't waiting for the network.
const QUIET: Duration = Duration::from_secs(1);
/// How often an answer that waits looks whether it may go on.
const LOOK: Duration = Duration::from_millis(100);

/// "Give me the bytes from start up to and including end."
#[derive(Clone, Serialize)]
pub struct Ask {
  n: u64,
  start: u64,
  end: u64,
}

struct Stream {
  size: u64,
  mime: String,
  at_once: u64,
  ask: Box<dyn Fn(Ask) -> bool + Send + Sync>,
  next: AtomicU64,
  waiting: Mutex<HashMap<u64, Sender<Option<Vec<u8>>>>>,
  over: AtomicBool,
  open: Mutex<HashMap<u64, TcpStream>>,
  reach: Mutex<Reach>,
}

/// How far the player may read. Where in the file something is playing is a guess from
/// the time, which is far off when some of a video takes much more data than the rest.
/// When the player runs out at the limit, it's known exactly, and the guess is corrected.
struct Reach {
  /// Where the player began reading, and how far it got. WebKitGTK asks again every
  /// 4 MB, and that isn't a new beginning.
  began: u64,
  got: u64,
  /// The time in the video when it began there.
  since: Option<f64>,
  until: u64,
  /// How much further than guessed it turned out to be.
  off: u64,
  /// It may read up to here in any case, after it ran out.
  given: u64,
  held: usize,
  sent: Instant,
}

impl Reach {
  fn new(at: u64) -> Self {
    let (until, off, given, held) = (0, 0, 0, 0);
    Self { began: at, got: at, since: None, until, off, given, held, sent: Instant::now() }
  }

  /// `stuck` when it should be playing but isn't. That's only for lack of data that was
  /// held back here if nothing was on its way.
  fn played(&mut self, size: u64, at: f64, duration: Option<f64>, stuck: bool) {
    let since = *self.since.get_or_insert(at);
    let duration = duration.filter(|d| *d > 0.0);
    let guess = |at: f64| duration.map_or(0, |d| (size as f64 * (at / d).clamp(0.0, 1.0)) as u64);
    if stuck && self.held > 0 && self.sent.elapsed() >= QUIET {
      let played = at - since;
      let more = if played >= 1.0 {
        let a_second = (self.got - self.began) as f64 / played;
        ((a_second * AHEAD_SECONDS) as u64).clamp(AHEAD, MOST)
      } else {
        AHEAD
      };
      self.given = self.got.saturating_add(more);
      self.off = self.got.saturating_sub(guess(at));
    }
    self.until = guess(at + AHEAD_SECONDS);
  }

  fn may_send(&self, began: u64, at: u64) -> bool {
    at < self.until.saturating_add(self.off).max(began.saturating_add(AHEAD)).max(self.given)
  }
}

impl Stream {
  /// Where what's now read from `start` began.
  fn began(&self, start: u64) -> u64 {
    let mut reach = self.reach.lock().unwrap();
    if start < reach.began || start > reach.got {
      // Skipped. What was learned was about another part of the file.
      *reach = Reach { held: reach.held, until: reach.until, ..Reach::new(start) };
    }
    reach.began
  }

  fn got_to(&self, at: u64, next: u64) {
    let mut reach = self.reach.lock().unwrap();
    // Otherwise it's an old answer, from before skipping.
    if (reach.began..=reach.got).contains(&at) {
      reach.got = reach.got.max(next);
    }
  }

  fn may_send(&self, began: u64, at: u64) -> bool {
    self.reach.lock().unwrap().may_send(began, at)
  }

  /// False once the player hung up or the file was closed.
  fn hold(&self, socket: &TcpStream, began: u64, at: u64) -> bool {
    if self.may_send(began, at) {
      return true;
    }
    self.reach.lock().unwrap().held += 1;
    let go_on = loop {
      if self.over.load(Ordering::SeqCst) || hung_up(socket) {
        break false;
      }
      if self.may_send(began, at) {
        break true;
      }
      std::thread::sleep(LOOK);
    };
    self.reach.lock().unwrap().held -= 1;
    go_on
  }

  fn read(&self, start: u64, end: u64) -> Option<Vec<u8>> {
    let n = self.next.fetch_add(1, Ordering::Relaxed);
    let (tell, answer) = channel();
    self.waiting.lock().unwrap().insert(n, tell);
    // Checked after it's in the list, so that closing can't miss it.
    let asked = !self.over.load(Ordering::SeqCst) && (self.ask)(Ask { n, start, end });
    let bytes = if asked { answer.recv_timeout(ANSWER).ok().flatten() } else { None };
    self.waiting.lock().unwrap().remove(&n);
    bytes.filter(|b| b.len() as u64 == end - start + 1)
  }

  fn close(&self) {
    self.over.store(true, Ordering::SeqCst);
    self.waiting.lock().unwrap().clear();
    for (_, socket) in self.open.lock().unwrap().drain() {
      let _ = socket.shutdown(Shutdown::Both);
    }
  }
}

/// Needs a short read timeout on the socket, which `serve` sets.
fn hung_up(socket: &TcpStream) -> bool {
  match socket.peek(&mut [0]) {
    Ok(n) => n == 0,
    Err(e) => !matches!(
      e.kind(),
      io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted
    ),
  }
}

type Streams = Arc<Mutex<HashMap<String, Arc<Stream>>>>;

#[derive(Default)]
pub struct Playing {
  streams: Streams,
  port: Mutex<Option<u16>>,
}

impl Playing {
  /// Only listens once something is played.
  fn port(&self) -> io::Result<u16> {
    let mut port = self.port.lock().unwrap();
    if let Some(port) = *port {
      return Ok(port);
    }
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let found = listener.local_addr()?.port();
    let streams = self.streams.clone();
    std::thread::Builder::new().name("karm-playing".into()).spawn(move || {
      for socket in listener.incoming() {
        let Ok(socket) = socket else {
          // Out of sockets, say: don't spin.
          std::thread::sleep(Duration::from_millis(100));
          continue;
        };
        let streams = streams.clone();
        let _ = std::thread::Builder::new().spawn(move || {
          // Errors here are the player hanging up, which it does whenever you skip.
          let _ = serve(socket, &streams);
        });
      }
    })?;
    *port = Some(found);
    Ok(found)
  }

  fn begin(
    &self,
    id: String,
    size: u64,
    mime: &str,
    at_once: Option<u64>,
    ask: impl Fn(Ask) -> bool + Send + Sync + 'static,
  ) -> Result<String, String> {
    if id.len() < 32 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
      return Err("This can't be played.".into());
    }
    let port = self.port().map_err(|e| e.to_string())?;
    let url = format!("http://127.0.0.1:{port}/{id}");
    let stream = Arc::new(Stream {
      size,
      mime: safe_type(mime),
      at_once: at_once.unwrap_or(AT_ONCE).clamp(1, AT_ONCE),
      ask: Box::new(ask),
      next: AtomicU64::new(0),
      waiting: Mutex::default(),
      over: AtomicBool::new(false),
      open: Mutex::default(),
      reach: Mutex::new(Reach::new(0)),
    });
    let old = self.streams.lock().unwrap().insert(id, stream);
    if let Some(old) = old {
      old.close();
    }
    Ok(url)
  }

  fn end(&self, id: &str) {
    let stream = self.streams.lock().unwrap().remove(id);
    if let Some(stream) = stream {
      stream.close();
    }
  }

  fn at(&self, id: &str, at: f64, duration: Option<f64>, stuck: bool) {
    if let Some(stream) = self.streams.lock().unwrap().get(id) {
      stream.reach.lock().unwrap().played(stream.size, at, duration, stuck);
    }
  }

  fn answer(&self, id: &str, n: u64, bytes: Option<Vec<u8>>) {
    let stream = self.streams.lock().unwrap().get(id).cloned();
    let waiting = stream.and_then(|s| s.waiting.lock().unwrap().remove(&n));
    if let Some(waiting) = waiting {
      let _ = waiting.send(bytes);
    }
  }
}

/// The type may come from someone else's card: nothing that could be a page or a script.
fn safe_type(mime: &str) -> String {
  let fine = (mime.starts_with("video/") || mime.starts_with("audio/"))
    && mime.len() < 100
    && mime.chars().all(|c| c.is_ascii_graphic() || c == ' ');
  if fine { mime.into() } else { "application/octet-stream".into() }
}

/// "bytes=5-", "bytes=5-9" or "bytes=-5", within the file. None if it's something else.
fn parse_range(text: &str, size: u64) -> Option<(u64, u64)> {
  let (from, to) = text.trim().strip_prefix("bytes=")?.split_once('-')?;
  let last = size.checked_sub(1)?;
  let (start, end) = if from.is_empty() {
    (size.saturating_sub(to.parse().ok()?), last)
  } else if to.is_empty() {
    (from.parse().ok()?, last)
  } else {
    (from.parse().ok()?, to.parse::<u64>().ok()?.min(last))
  };
  (start <= end).then_some((start, end))
}

fn refuse(mut socket: TcpStream, status: &str, more: &str) -> io::Result<()> {
  write!(socket, "HTTP/1.1 {status}\r\n{more}Content-Length: 0\r\nConnection: close\r\n\r\n")
}

fn serve(mut socket: TcpStream, streams: &Streams) -> io::Result<()> {
  socket.set_read_timeout(Some(Duration::from_secs(10)))?;
  let mut lines = BufReader::new(socket.try_clone()?.take(MAX_REQUEST)).lines();
  let first = lines.next().unwrap_or_else(|| Ok(String::new()))?;
  let mut range = None;
  loop {
    // Ended before the empty line: cut off, or too long.
    let Some(line) = lines.next() else { return refuse(socket, "400 Bad Request", "") };
    let line = line?;
    if line.is_empty() {
      break;
    }
    if let Some((name, value)) = line.split_once(':') {
      if name.eq_ignore_ascii_case("range") {
        range = Some(value.trim().to_string());
      }
    }
  }
  let mut words = first.split(' ');
  let (method, path) = (words.next().unwrap_or(""), words.next().unwrap_or(""));
  if method != "GET" && method != "HEAD" {
    return refuse(socket, "405 Method Not Allowed", "");
  }
  let stream = streams.lock().unwrap().get(path.trim_start_matches('/')).cloned();
  let Some(stream) = stream else { return refuse(socket, "404 Not Found", "") };

  let size = stream.size;
  let (status, start, end) = match &range {
    None => ("200 OK", 0, size.saturating_sub(1)),
    Some(text) => match parse_range(text, size) {
      Some((start, end)) => ("206 Partial Content", start, end),
      None => {
        let more = format!("Content-Range: bytes */{size}\r\n");
        return refuse(socket, "416 Range Not Satisfiable", &more);
      }
    },
  };
  let length = if size == 0 { 0 } else { end - start + 1 };
  let mut head = format!(
    "HTTP/1.1 {status}\r\nContent-Type: {}\r\nContent-Length: {length}\r\nAccept-Ranges: bytes\r\n\
     Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n",
    stream.mime
  );
  if range.is_some() {
    head += &format!("Content-Range: bytes {start}-{end}/{size}\r\n");
  }
  head += "\r\n";
  if method == "HEAD" || length == 0 {
    return socket.write_all(head.as_bytes());
  }

  socket.set_read_timeout(Some(LOOK))?;
  let me = stream.next.fetch_add(1, Ordering::Relaxed);
  stream.open.lock().unwrap().insert(me, socket.try_clone()?);
  let sent = send(&mut socket, &stream, &head, start, end);
  stream.open.lock().unwrap().remove(&me);
  sent
}

/// When the player has enough for now it stops reading, and this waits in `write_all`.
fn send(socket: &mut TcpStream, stream: &Stream, head: &str, start: u64, end: u64) -> io::Result<()> {
  let mut at = start;
  let began = stream.began(start);
  while at <= end {
    if !stream.hold(socket, began, at) {
      return socket.shutdown(Shutdown::Both);
    }
    let to = end.min(at + stream.at_once - 1);
    // Before it's sent: the player may hang up and ask for the rest of it.
    stream.got_to(at, to + 1);
    let Some(bytes) = stream.read(at, to) else {
      if at == start {
        return refuse(socket.try_clone()?, "502 Bad Gateway", "");
      }
      // Shorter than promised, so the player knows it isn't the end.
      return socket.shutdown(Shutdown::Both);
    };
    if at == start {
      socket.write_all(head.as_bytes())?;
    }
    let sent = socket.write_all(&bytes);
    stream.reach.lock().unwrap().sent = Instant::now();
    sent?;
    at = to + 1;
  }
  Ok(())
}

// Beginning and ending run one after the other, so that an id can be used again.
#[tauri::command]
pub fn play_begin(
  playing: State<'_, Playing>,
  id: String,
  size: u64,
  mime: String,
  at_once: Option<u64>,
  ask: Channel<Ask>,
) -> Result<String, String> {
  playing.begin(id, size, &mime, at_once, move |what| ask.send(what).is_ok())
}

#[tauri::command]
pub fn play_end(playing: State<'_, Playing>, id: String) {
  playing.end(&id);
}

/// Where it's playing, in seconds. `stuck` when it should be playing but isn't.
#[tauri::command]
pub fn play_at(
  playing: State<'_, Playing>,
  id: String,
  at: f64,
  duration: Option<f64>,
  stuck: bool,
) {
  playing.at(&id, at, duration, stuck);
}

/// No data means that it couldn't be fetched.
#[tauri::command(async)]
pub fn play_answer(playing: State<'_, Playing>, id: String, n: u64, data: Option<String>) {
  playing.answer(&id, n, data.and_then(|d| STANDARD.decode(d).ok()));
}

#[cfg(test)]
mod tests {
  use super::*;

  const ID: &str = "0b7c6f3e-5d1f-4c0e-9f55-2f6f0c1f7a11";

  fn film() -> Vec<u8> {
    (0..9_000_000u32).map(|n| (n % 251) as u8).collect()
  }

  /// Something playing, with a stand-in for the window.
  fn start(works: bool) -> (Arc<Playing>, String) {
    start_with(film(), works)
  }

  fn start_with(film: Vec<u8>, works: bool) -> (Arc<Playing>, String) {
    let playing = Arc::new(Playing::default());
    let (film, window) = (Arc::new(film), playing.clone());
    let url = playing
      .begin(ID.into(), film.len() as u64, "video/mp4", None, move |a| {
        let (film, window) = (film.clone(), window.clone());
        std::thread::spawn(move || {
          let part = film[a.start as usize..=a.end as usize].to_vec();
          window.answer(ID, a.n, works.then_some(part));
        });
        true
      })
      .unwrap();
    (playing, url)
  }

  fn get(url: &str, method: &str, more: &str) -> (String, Vec<u8>) {
    let (host, path) = url.strip_prefix("http://").unwrap().split_once('/').unwrap();
    let mut socket = TcpStream::connect(host).unwrap();
    write!(socket, "{method} /{path} HTTP/1.1\r\nHost: {host}\r\n{more}\r\n").unwrap();
    let mut all = Vec::new();
    socket.read_to_end(&mut all).unwrap();
    let at = all.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    (String::from_utf8(all[..at].to_vec()).unwrap(), all[at + 4..].to_vec())
  }

  #[test]
  fn reads_ranges() {
    assert_eq!(parse_range("bytes=0-", 10), Some((0, 9)));
    assert_eq!(parse_range("bytes=3-5", 10), Some((3, 5)));
    assert_eq!(parse_range("bytes=3-50", 10), Some((3, 9)));
    assert_eq!(parse_range("bytes=-4", 10), Some((6, 9)));
    assert_eq!(parse_range("bytes=-40", 10), Some((0, 9)));
    for bad in ["bytes=10-", "bytes=5-3", "bytes=-0", "bytes=-", "bytes=a-b", "lines=1-2", ""] {
      assert_eq!(parse_range(bad, 10), None, "{bad}");
    }
    assert_eq!(parse_range("bytes=0-", 0), None);
  }

  #[test]
  fn only_calls_it_a_video_or_sound() {
    assert_eq!(safe_type("audio/mpeg"), "audio/mpeg");
    for bad in ["text/html", "video/mp4\r\nSet-Cookie: a", ""] {
      assert_eq!(safe_type(bad), "application/octet-stream");
    }
  }

  #[test]
  fn sends_all_of_it_or_any_part() {
    let (_playing, url) = start(true);
    let film = film();
    let (head, body) = get(&url, "GET", "");
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    assert!(body == film);
    let (head, body) = get(&url, "GET", "range: bytes=4194300-8500000\r\n");
    assert!(head.starts_with("HTTP/1.1 206"), "{head}");
    assert!(head.contains("Content-Range: bytes 4194300-8500000/9000000"), "{head}");
    assert!(body == film[4_194_300..=8_500_000]);
    let (head, body) = get(&url, "HEAD", "");
    assert!(head.contains("Content-Length: 9000000") && body.is_empty(), "{head}");
    assert!(get(&url, "GET", "Range: bytes=9000000-\r\n").0.starts_with("HTTP/1.1 416"));
    assert!(get(&url, "POST", "").0.starts_with("HTTP/1.1 405"));
  }

  #[test]
  fn asks_for_less_at_once_when_told_to() {
    let playing = Playing::default();
    let (tell, asked) = channel();
    let url = playing
      .begin(ID.into(), 9_000_000, "video/mp4", Some(1_000_000), move |a| {
        tell.send((a.start, a.end)).is_ok() && false
      })
      .unwrap();
    assert!(get(&url, "GET", "").0.starts_with("HTTP/1.1 502"));
    assert_eq!(asked.recv().unwrap(), (0, 999_999));
  }

  #[test]
  fn needs_the_id_and_stops_when_closed() {
    let (playing, url) = start(true);
    assert!(get(&url.replace("0b7c", "0b7d"), "GET", "").0.starts_with("HTTP/1.1 404"));
    assert!(playing.begin("short".into(), 1, "video/mp4", None, |_| true).is_err());
    playing.end(ID);
    assert!(get(&url, "GET", "").0.starts_with("HTTP/1.1 404"));
  }

  #[test]
  fn says_when_a_part_cant_be_fetched() {
    let (_playing, url) = start(false);
    assert!(get(&url, "GET", "").0.starts_with("HTTP/1.1 502"));
  }

  #[test]
  fn closing_lets_go_of_a_player_that_waits() {
    let playing = Playing::default();
    let url = playing.begin(ID.into(), 100, "video/mp4", None, |_| true).unwrap();
    let waiting = std::thread::spawn(move || {
      let (host, path) = url.strip_prefix("http://").unwrap().split_once('/').unwrap();
      let mut socket = TcpStream::connect(host).unwrap();
      write!(socket, "GET /{path} HTTP/1.1\r\n\r\n").unwrap();
      let mut all = Vec::new();
      let _ = socket.read_to_end(&mut all);
    });
    std::thread::sleep(Duration::from_millis(200));
    let before = std::time::Instant::now();
    playing.end(ID);
    waiting.join().unwrap();
    assert!(before.elapsed() < Duration::from_secs(5));
  }

  /// Reads until nothing comes for a while.
  fn read_on(socket: &mut TcpStream) -> usize {
    socket.set_read_timeout(Some(Duration::from_millis(700))).unwrap();
    let (mut got, mut some) = (0, vec![0; 1 << 20]);
    while let Ok(n) = socket.read(&mut some) {
      if n == 0 {
        break;
      }
      got += n;
    }
    got
  }

  fn until_true(what: impl Fn() -> bool) {
    let before = std::time::Instant::now();
    while !what() {
      assert!(before.elapsed() < Duration::from_secs(5));
      std::thread::sleep(Duration::from_millis(20));
    }
  }

  const MB: u64 = 1024 * 1024;

  #[test]
  fn stays_a_bit_ahead_of_what_is_played() {
    // A megabyte a second.
    let (playing, url) = start_with(vec![7; 100 * MB as usize], true);
    let (host, path) = url.strip_prefix("http://").unwrap().split_once('/').unwrap();
    let ask = |from: u64| {
      let mut socket = TcpStream::connect(host).unwrap();
      write!(socket, "GET /{path} HTTP/1.1\r\nRange: bytes={from}-\r\n\r\n").unwrap();
      socket
    };
    // The head of the answer comes on top.
    let about = |got: usize, mb: u64| {
      let mb = (mb * MB) as usize;
      assert!(got >= mb && got < mb + 1000, "{got}");
    };
    let held = || playing.streams.lock().unwrap()[ID].reach.lock().unwrap().held;
    let at = |at: f64, stuck: bool| playing.at(ID, at, Some(100.0), stuck);

    let mut socket = ask(0);
    about(read_on(&mut socket), 16);
    at(4.0, false);
    about(read_on(&mut socket), 8);
    std::thread::sleep(QUIET);
    // It's at 24 MB and not 4, so 20 s more are up to 44.
    at(4.0, true);
    about(read_on(&mut socket), 20);

    // Hanging up and asking for what comes next, as WebKitGTK does, doesn't get it more.
    drop(socket);
    let mut socket = ask(44 * MB);
    about(read_on(&mut socket), 0);

    // Skipping ahead: starts at once, and the old one is let go.
    assert_eq!(held(), 1);
    drop(socket);
    until_true(|| held() == 0);
    let mut socket = ask(60 * MB);
    about(read_on(&mut socket), 16);
    playing.end(ID);
    assert_eq!(read_on(&mut socket), 0);
  }

  /// 1000 MB, 1000 s. Played from the start, and held back at `got`.
  fn ran_out(got: u64, ago: Duration) -> Reach {
    let mut reach = Reach::new(0);
    reach.played(1000 * MB, 0.0, Some(1000.0), false);
    Reach { got, held: 1, sent: Instant::now().checked_sub(ago).unwrap(), ..reach }
  }

  fn limit(reach: &Reach) -> u64 {
    (0..=1000).find(|mb| !reach.may_send(0, mb * MB)).unwrap()
  }

  #[test]
  fn a_slow_network_gets_it_no_more() {
    for (held, ago) in [(1, Duration::ZERO), (0, QUIET)] {
      let mut reach = Reach { held, ..ran_out(20 * MB, ago) };
      for _ in 0..20 {
        reach.played(1000 * MB, 5.0, Some(1000.0), true);
      }
      assert_eq!(limit(&reach), 25);
    }
  }

  #[test]
  fn running_out_corrects_the_guess() {
    // 20 MB took 10 s, so 20 s more are 40 MB. Saying so again changes nothing.
    let mut reach = ran_out(20 * MB, QUIET);
    for _ in 0..20 {
      reach.played(1000 * MB, 10.0, Some(1000.0), true);
      assert_eq!(limit(&reach), 60);
    }
    // Later it's 10 MB further than the time says, and not twice as far.
    reach.played(1000 * MB, 100.0, Some(1000.0), false);
    assert_eq!(limit(&reach), 130);

    // Never more than this at once, and little when it can't be told.
    let mut reach = ran_out(20 * MB, QUIET);
    reach.played(1000 * MB, 1.0, Some(1000.0), true);
    assert_eq!(limit(&reach), 20 + 96);
    for (at, duration) in [(0.0, Some(1000.0)), (0.0, None), (0.5, Some(0.0))] {
      let mut reach = ran_out(20 * MB, QUIET);
      reach.played(1000 * MB, at, duration, true);
      assert!((36..=41).contains(&limit(&reach)), "{}", limit(&reach));
    }
  }

  #[test]
  fn skipping_forgets_what_was_learned() {
    let playing = Playing::default();
    playing.begin(ID.into(), 1000 * MB, "video/mp4", None, |_| true).unwrap();
    let stream = playing.streams.lock().unwrap()[ID].clone();
    *stream.reach.lock().unwrap() = ran_out(20 * MB, QUIET);
    playing.at(ID, 1.0, Some(1000.0), true);
    assert_eq!(stream.began(10 * MB), 0);
    assert!(stream.may_send(0, 115 * MB));
    assert_eq!(stream.began(500 * MB), 500 * MB);
    assert!(stream.may_send(500 * MB, 515 * MB));
    assert!(!stream.may_send(500 * MB, 516 * MB));
  }
}
