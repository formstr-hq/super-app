import { describe, expect, it } from "vitest";

import { line, readPasted, words } from "./pastedConnection";

const github = { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] };

describe("reading what a README says", () => {
  it.each([
    ["a command", "npx -y @modelcontextprotocol/server-github"],
    ["one with a prompt", "$ npx -y @modelcontextprotocol/server-github"],
    ["a code block", "```bash\nnpx -y @modelcontextprotocol/server-github\n```"],
    [
      "claude mcp add",
      "claude mcp add github -s user -- npx -y @modelcontextprotocol/server-github",
    ],
    ["the same without --", "claude mcp add github npx -y @modelcontextprotocol/server-github"],
    ["Claude's settings", JSON.stringify({ mcpServers: { github } })],
    ["VS Code's", JSON.stringify({ mcp: { servers: { github } } })],
    ["only the part to add", `"github": ${JSON.stringify(github)},`],
    [
      "opencode's",
      JSON.stringify({ mcp: { github: { type: "local", command: ["npx", ...github.args] } } }),
    ],
    [
      "a comma too many",
      `{"mcpServers": {"github": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-github",]}}}`,
    ],
  ])("%s", (_, text) => {
    expect(readPasted(text)).toEqual({ name: "github", ...github, env: {} });
  });

  it("leaves placeholders to fill in, and keeps real values", () => {
    const env = { A: "<YOUR_KEY>", B: "${TOKEN}", C: "your-api-key", D: "https://x.org", E: 5 };
    expect(readPasted(JSON.stringify({ x: { command: "x", env } })).env).toEqual({
      A: "",
      B: "",
      C: "",
      D: "https://x.org",
      E: "5",
    });
    expect(readPasted("API_KEY=abc DEBUG=1 uvx mcp-server-time")).toEqual({
      name: "time",
      command: "uvx",
      args: ["mcp-server-time"],
      env: { API_KEY: "abc", DEBUG: "1" },
    });
    expect(readPasted('claude mcp add -e KEY="a b" -e K2=v db -- node x.js').env).toEqual({
      KEY: "a b",
      K2: "v",
    });
  });

  it("web addresses, with their headers", () => {
    expect(readPasted("https://mcp.linear.app/sse")).toEqual({
      name: "linear",
      url: "https://mcp.linear.app/sse",
      headers: {},
    });
    expect(
      readPasted(
        'claude mcp add --transport http stripe https://mcp.stripe.com --header "Authorization: Bearer <token>"',
      ),
    ).toEqual({
      name: "stripe",
      url: "https://mcp.stripe.com/",
      transport: "http",
      headers: { Authorization: "Bearer " },
    });
    expect(readPasted('{"url": "https://a.dev/mcp", "headers": {"X-Key": "k1"}}').headers).toEqual({
      "X-Key": "k1",
    });
  });

  it("names a program in a folder after its project", () => {
    expect(readPasted("node /home/me/social-mcp/dist/index.js").name).toBe("social");
    expect(readPasted("python3 '/home/me/my tools/weather.py'")).toMatchObject({
      name: "weather",
      args: ["/home/me/my tools/weather.py"],
    });
  });

  it("says what's wrong", () => {
    expect(() => readPasted(" ")).toThrow("Paste something");
    expect(() => readPasted('{"mcpServers": {"a": {"command"')).toThrow("part of it is missing");
    expect(() => readPasted(JSON.stringify({ mcpServers: { a: github, b: github } }))).toThrow(
      "2 in there (a, b)",
    );
    expect(() => readPasted('node "x')).toThrow("isn’t closed");
  });
});

describe("what looks like Claude's but isn't, and the other way round", () => {
  const docker = [
    "run",
    "-i",
    "--rm",
    "-e",
    "GITHUB_TOKEN",
    "ghcr.io/github/github-mcp-server:latest",
  ];
  it("leaves a command's own options alone, and asks for what Docker passes on", () => {
    for (const dashes of ["", "-- "])
      expect(readPasted(`claude mcp add gh ${dashes}docker ${docker.join(" ")}`)).toEqual({
        ...{ name: "gh", command: "docker", args: docker, env: { GITHUB_TOKEN: "" } },
      });
    expect(readPasted(`docker ${docker.join(" ")}`).name).toBe("github");
    expect(readPasted("claude mcp add x npx pkg -t stdio -s 5 -H h").args).toEqual([
      "pkg",
      "-t",
      "stdio",
      "-s",
      "5",
      "-H",
      "h",
    ]);
    expect(readPasted("claude mcp add x npx pkg -e KEY=v --scope user")).toMatchObject({
      args: ["pkg"],
      env: { KEY: "v" },
    });
  });
  it("reads add-json, VS Code's and Codex's, and never runs an agent instead", () => {
    const json = '{"type":"stdio","command":"npx","args":["-y","x"],"env":{"T":"abc"}}';
    const expected = { name: "my-x", command: "npx", args: ["-y", "x"], env: { T: "abc" } };
    expect(readPasted(`claude mcp add-json my-x '${json}'`)).toEqual(expected);
    expect(
      readPasted(`claude mcp add-json -s user my-x '${JSON.stringify(JSON.parse(json), null, 2)}'`),
    ).toEqual(expected);
    expect(readPasted(`code --add-mcp '{"name":"my-x",${json.slice(1)}'`)).toEqual(expected);
    expect(readPasted("codex mcp add my-x --env T=abc -- npx -y x")).toEqual(expected);
    expect(readPasted("codex mcp add l --url https://l.dev/mcp")).toEqual({
      name: "l",
      url: "https://l.dev/mcp",
      headers: {},
    });
    expect(() => readPasted("claude mcp add-from-claude-desktop")).toThrow("sets up an agent");
    expect(() => readPasted("claude mcp add --new-thing v x npx y")).toThrow("--new-thing");
    expect(readPasted("claude mcp serve")).toMatchObject({
      command: "claude",
      args: ["mcp", "serve"],
    });
  });
  it("keeps how a web server is spoken to", () => {
    expect(readPasted('{"x":{"type":"sse","url":"https://a.dev/events"}}').transport).toBe("sse");
    expect(readPasted("claude mcp add -t sse x https://a.dev/events").transport).toBe("sse");
    expect(readPasted('{"x":{"type":"streamable-http","url":"https://a.dev/sse"}}').transport).toBe(
      "http",
    );
  });
  it("empties placeholders, but not names that are real", () => {
    const env = {
      A: "my-project",
      B: "my_database",
      C: "my-api-key",
      D: "postgres://u:<password>@h",
      E: "$HOME/data",
      F: "${HOME}/x",
    };
    expect(readPasted(JSON.stringify({ x: { command: "x", env } })).env).toEqual({
      ...env,
      C: "",
      D: "",
    });
    expect(
      readPasted('{"url":"https://a.dev","headers":{"Authorization":"Bearer ${TOKEN}"}}').headers,
    ).toEqual({ Authorization: "Bearer " });
  });
  it("takes one command, not several", () => {
    expect(() => readPasted("npm install -g x\nx serve")).toThrow("more than one command");
    expect(() => readPasted("cd x && node y.js")).toThrow("one program");
    expect(readPasted("# Start it\nnpx \\\n  -y x\n")).toMatchObject({
      command: "npx",
      args: ["-y", "x"],
    });
    expect(readPasted('x "a && b" "&&"').args).toEqual(["a && b", "&&"]);
  });
});

it("a command survives being shown and read again", () => {
  for (const all of [
    ["a", "b c", 'say "hi"', "", "it's"],
    ["C:\\Program Files\\x.exe", "-y"],
  ])
    expect(words(line(all[0], all.slice(1)))).toEqual(all);
});
