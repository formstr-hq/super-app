import {
  Alert,
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  Divider,
  Tab,
  Tabs,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import {
  ArrowLeft,
  ArrowUpRight,
  Bitcoin,
  BookOpen,
  CalendarDays,
  Check,
  Cpu,
  Dice5,
  Dumbbell,
  Earth,
  Footprints,
  HouseHeart,
  Laptop,
  MapPin,
  Palette,
  Sparkles,
  Sprout,
  Utensils,
} from "lucide-react";
import { useEffect, useState } from "react";

import { eventAddress, fetchPublicDirectory } from "../../lib/calendar/publicEvents";
import type { AppCalendarEvent } from "../../lib/calendar/types";
import { useCategorySubscriptions } from "../../lib/calendar/useCategorySubscriptions";

import { EventDetailsDialog } from "./EventDetailsDialog";

const topics = [
  {
    name: "AI",
    tags: ["ai", "artificial intelligence", "machine learning"],
    icon: Cpu,
    color: "#de619b",
  },
  {
    name: "Crypto",
    tags: ["crypto", "bitcoin", "nostr", "blockchain"],
    icon: Bitcoin,
    color: "#9472ed",
  },
  { name: "Family", tags: ["family", "kids"], icon: HouseHeart, color: "#bd64cf" },
  { name: "Books", tags: ["books", "reading", "literature"], icon: BookOpen, color: "#bd9027" },
  { name: "Games", tags: ["games", "gaming"], icon: Dice5, color: "#cf812e" },
  { name: "Tech", tags: ["tech", "technology", "software"], icon: Laptop, color: "#588ae3" },
  {
    name: "Food & Drink",
    tags: ["food", "drink", "food & drink"],
    icon: Utensils,
    color: "#d67e34",
  },
  { name: "Running", tags: ["running", "run"], icon: Footprints, color: "#81a948" },
  {
    name: "Arts & Culture",
    tags: ["arts", "art", "culture", "music", "arts & culture"],
    icon: Palette,
    color: "#b6a53b",
  },
  { name: "Climate", tags: ["climate", "environment"], icon: Earth, color: "#53a368" },
  { name: "Fitness", tags: ["fitness", "sports"], icon: Dumbbell, color: "#3b9ecd" },
  { name: "Wellness", tags: ["wellness", "health", "yoga"], icon: Sprout, color: "#4aa9a8" },
];

const grid = {
  display: "grid",
  gridTemplateColumns: {
    xs: "1fr",
    sm: "repeat(2, minmax(0, 1fr))",
    lg: "repeat(3, minmax(0, 1fr))",
  },
  gap: 1.25,
};
const tile = {
  p: 1.75,
  gap: 1.5,
  justifyContent: "flex-start",
  textAlign: "left",
  border: 1,
  borderColor: "divider",
  bgcolor: "background.paper",
  borderRadius: 2,
  minWidth: 0,
  "&:hover": { bgcolor: "action.hover" },
} as const;

function countLabel(count: number) {
  return `${count} ${count === 1 ? "event" : "events"}`;
}

function eventTopics(event: AppCalendarEvent) {
  const tags = event.categories.map((tag) => tag.trim().toLowerCase().replace(/^#/, ""));
  const matched = topics.filter((topic) => topic.tags.some((tag) => tags.includes(tag)));
  return matched.length ? matched.map((topic) => topic.name) : ["Other"];
}

interface Selection {
  isCategory: boolean;
  label: string;
  events: AppCalendarEvent[];
}

function Timeline({
  events,
  onSelect,
  now,
}: {
  events: AppCalendarEvent[];
  onSelect: (event: AppCalendarEvent) => void;
  now: number;
}) {
  const days = new Map<string, AppCalendarEvent[]>();
  for (const event of events) {
    const day = new Date(event.begin).toDateString();
    const group = days.get(day);
    if (group) group.push(event);
    else days.set(day, [event]);
  }
  return (
    <Box sx={{ display: "grid", gap: 2.5 }}>
      {Array.from(days, ([day, entries]) => {
        const date = new Date(entries[0].begin);
        return (
          <Box
            key={day}
            sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "100px 1fr" }, gap: 1 }}
          >
            <Box>
              <Typography fontWeight={650}>
                {date.toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  ...(date.getFullYear() !== new Date(now).getFullYear() && {
                    year: "numeric" as const,
                  }),
                })}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {date.toLocaleDateString(undefined, { weekday: "long" })}
              </Typography>
            </Box>
            <Box
              sx={{
                display: "grid",
                gap: 1.25,
                pl: 2,
                borderLeft: "1px dashed",
                borderColor: "divider",
                position: "relative",
                "&::before": {
                  content: '""',
                  position: "absolute",
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  bgcolor: "text.secondary",
                  left: -4.5,
                  top: 7,
                },
              }}
            >
              {entries.map((event) => (
                <ButtonBase key={eventAddress(event)} sx={tile} onClick={() => onSelect(event)}>
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="caption" color="text.secondary">
                      {event.begin <= now && event.end > now && (
                        <Box component="strong" sx={{ color: "var(--fs-accent)", mr: 1 }}>
                          Live
                        </Box>
                      )}
                      {event.allDay
                        ? "All day"
                        : new Date(event.begin).toLocaleTimeString(undefined, {
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                    </Typography>
                    <Typography variant="h6" sx={{ my: 0.4, overflowWrap: "anywhere" }}>
                      {event.title || "Untitled event"}
                    </Typography>
                    {event.location.length > 0 && (
                      <Typography variant="body2" color="text.secondary" noWrap>
                        <MapPin size={13} /> {event.location.join(" · ")}
                      </Typography>
                    )}
                    {event.description && (
                      <Typography variant="body2" noWrap color="text.secondary">
                        {event.description}
                      </Typography>
                    )}
                  </Box>
                  {event.image && /^https?:\/\//i.test(event.image) && (
                    <Box
                      component="img"
                      src={event.image}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      sx={{
                        width: { xs: 64, sm: 88 },
                        aspectRatio: "1",
                        objectFit: "cover",
                        borderRadius: 1.5,
                      }}
                    />
                  )}
                </ButtonBase>
              ))}
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}

export function PublicEventsView({
  onBack,
  currentUserPubkey,
}: {
  onBack: () => void;
  currentUserPubkey: string | null;
}) {
  const { subscriptions, toggleSubscription } = useCategorySubscriptions(currentUserPubkey);
  const [tab, setTab] = useState<"discover" | "events">("discover");
  const [period, setPeriod] = useState<"upcoming" | "past">("upcoming");
  const [directory, setDirectory] = useState<Awaited<
    ReturnType<typeof fetchPublicDirectory>
  > | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [detail, setDetail] = useState<AppCalendarEvent | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    let active = true;
    setError(false);
    fetchPublicDirectory()
      .then((result) => {
        if (active) setDirectory(result);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);

  const events = directory?.events ?? [];
  const browse = (label: string, matches: AppCalendarEvent[], isCategory = false) => {
    setSelection({ label, events: matches, isCategory });
    setPeriod(matches.some((event) => event.end > now) ? "upcoming" : "past");
  };
  const feed =
    tab === "discover" && selection
      ? selection.events
      : events.filter((event) => eventTopics(event).some((topic) => subscriptions.has(topic)));
  const visible = feed
    .filter((event) => (period === "upcoming" ? event.end > now : event.end <= now))
    .sort((a, b) => (period === "upcoming" ? a.begin - b.begin : b.begin - a.begin));
  const categories = new Map<string, AppCalendarEvent[]>();
  const locations = new Map<string, AppCalendarEvent[]>();
  for (const event of events) {
    for (const name of eventTopics(event)) {
      if (!categories.has(name)) categories.set(name, []);
      categories.get(name)!.push(event);
    }
    for (const name of new Set(
      event.location
        .map((location) => location.trim())
        .filter((location) => location && !/^https?:\/\//i.test(location)),
    )) {
      if (!locations.has(name)) locations.set(name, []);
      locations.get(name)!.push(event);
    }
  }
  const featured = (directory?.calendars ?? [])
    .map((calendar) => ({
      calendar,
      matches: events.filter((event) => calendar.members.has(eventAddress(event))),
    }))
    .filter(({ matches }) => matches.length)
    .sort((a, b) => b.matches.length - a.matches.length)
    .slice(0, 6);
  const categoryTiles =
    categories.has("Other") || subscriptions.has("Other")
      ? [...topics, { name: "Other", icon: Sparkles, color: "#8995ac" }]
      : topics;

  const topic = selection?.isCategory
    ? categoryTiles.find((item) => item.name === selection.label)
    : undefined;
  const TopicIcon = topic?.icon;
  return (
    <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
      <Box sx={{ maxWidth: 960, mx: "auto", pb: 6, px: { xs: 0, md: 2 } }}>
        <Button size="small" startIcon={<ArrowLeft size={14} />} onClick={onBack}>
          Back to calendar
        </Button>
        <Typography variant="h4" component="h1" sx={{ mt: 1.5 }}>
          Public Events
        </Typography>
        <Tabs
          aria-label="Public events views"
          value={tab}
          onChange={(_, next) => {
            setTab(next);
            setPeriod("upcoming");
            setSelection(null);
          }}
          sx={{ mb: 3, borderBottom: 1, borderColor: "divider" }}
        >
          <Tab value="discover" label="Discover" />
          <Tab value="events" label="Events" />
        </Tabs>
        {error ? (
          <Alert
            severity="error"
            action={<Button onClick={() => setAttempt((value) => value + 1)}>Retry</Button>}
          >
            Couldn’t load public events.
          </Alert>
        ) : !directory ? (
          <Box role="status" sx={{ py: 5, display: "flex", gap: 1.5, alignItems: "center" }}>
            <CircularProgress size={18} />
            Loading public events…
          </Box>
        ) : tab === "discover" && !selection ? (
          <>
            <Typography variant="h5" component="h2">
              Discover Events
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 3 }}>
              Browse public events by topic, calendar, or location.
            </Typography>
            <Typography variant="h6" component="h3" sx={{ mb: 1.5 }}>
              Browse by Category
            </Typography>
            <Box sx={grid}>
              {categoryTiles.map(({ name, icon: Icon, color }) => {
                const matches = categories.get(name) ?? [];
                return (
                  <ButtonBase key={name} sx={tile} onClick={() => browse(name, matches, true)}>
                    <Icon size={25} color={color} />
                    <Box>
                      <Typography variant="subtitle2">{name}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {countLabel(matches.length)}
                      </Typography>
                    </Box>
                    {subscriptions.has(name) && (
                      <Check size={16} aria-label="Subscribed" style={{ marginLeft: "auto" }} />
                    )}
                  </ButtonBase>
                );
              })}
            </Box>
            {events.length === 0 && (
              <Typography color="text.secondary" sx={{ mt: 2 }}>
                No public events found on your calendar relays.
              </Typography>
            )}
            {featured.length > 0 && (
              <>
                <Divider sx={{ my: 3 }} />
                <Typography variant="h6" component="h3" sx={{ mb: 1.5 }}>
                  Featured Calendars
                </Typography>
                <Box sx={grid}>
                  {featured.map(({ calendar, matches }) => (
                    <ButtonBase
                      key={calendar.address}
                      sx={{ ...tile, alignItems: "stretch", flexDirection: "column" }}
                      onClick={() => browse(calendar.title, matches)}
                    >
                      <Box
                        sx={{
                          display: "flex",
                          justifyContent: "space-between",
                          color: "var(--fs-accent)",
                        }}
                      >
                        <CalendarDays size={24} />
                        <ArrowUpRight size={16} />
                      </Box>
                      <Box>
                        <Typography variant="subtitle2">{calendar.title}</Typography>
                        <Typography variant="caption" color="text.secondary">
                          {countLabel(matches.length)}
                        </Typography>
                      </Box>
                      {calendar.description && (
                        <Typography variant="body2" color="text.secondary" noWrap>
                          {calendar.description}
                        </Typography>
                      )}
                    </ButtonBase>
                  ))}
                </Box>
              </>
            )}
            {locations.size > 0 && (
              <>
                <Divider sx={{ my: 3 }} />
                <Typography variant="h6" component="h3" sx={{ mb: 1.5 }}>
                  Explore by Location
                </Typography>
                <Box sx={grid}>
                  {Array.from(locations)
                    .sort((a, b) => b[1].length - a[1].length)
                    .slice(0, 12)
                    .map(([name, matches]) => (
                      <ButtonBase key={name} sx={tile} onClick={() => browse(name, matches)}>
                        <MapPin size={19} />
                        <Box sx={{ minWidth: 0 }}>
                          <Typography variant="subtitle2" noWrap>
                            {name}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {countLabel(matches.length)}
                          </Typography>
                        </Box>
                      </ButtonBase>
                    ))}
                </Box>
              </>
            )}
          </>
        ) : (
          <>
            {selection && (
              <Box sx={{ mb: 3 }}>
                <Button
                  size="small"
                  startIcon={<ArrowLeft size={14} />}
                  onClick={() => setSelection(null)}
                >
                  Back to Discover
                </Button>
                <Box
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 2,
                    py: 2.5,
                    borderBottom: 1,
                    borderColor: "divider",
                  }}
                >
                  {TopicIcon && (
                    <Box
                      sx={{
                        display: "grid",
                        placeItems: "center",
                        width: 64,
                        height: 64,
                        borderRadius: 3,
                        color: topic?.color,
                        bgcolor: "background.paper",
                      }}
                    >
                      <TopicIcon size={36} />
                    </Box>
                  )}
                  <Box sx={{ flex: "1 1 160px" }}>
                    <Typography variant="h4" component="h2">
                      {selection.label}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {countLabel(selection.events.length)}
                    </Typography>
                  </Box>
                  {selection.isCategory && (
                    <Button
                      variant={subscriptions.has(selection.label) ? "outlined" : "contained"}
                      aria-pressed={subscriptions.has(selection.label)}
                      onClick={() => toggleSubscription(selection.label)}
                      sx={{ borderRadius: 5, px: 3 }}
                    >
                      {subscriptions.has(selection.label) ? "Subscribed" : "Subscribe"}
                    </Button>
                  )}
                </Box>
              </Box>
            )}
            <Box
              sx={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                mb: 2.5,
              }}
            >
              <Typography variant="h5" component="h2">
                Events
              </Typography>
              <ToggleButtonGroup
                size="small"
                exclusive
                value={period}
                aria-label="Event dates"
                onChange={(_, value) => value && setPeriod(value)}
              >
                <ToggleButton value="upcoming">Upcoming</ToggleButton>
                <ToggleButton value="past">Past</ToggleButton>
              </ToggleButtonGroup>
            </Box>
            {tab === "events" && !subscriptions.size ? (
              <Box>
                <Typography color="text.secondary" sx={{ mb: 1 }}>
                  Subscribe to a category in Discover to see its events here.
                </Typography>
                <Button onClick={() => setTab("discover")}>Browse categories</Button>
              </Box>
            ) : visible.length ? (
              <Timeline events={visible} onSelect={setDetail} now={now} />
            ) : (
              <Typography color="text.secondary">
                No {period} events{selection ? ` for ${selection.label}` : ""}.
              </Typography>
            )}
          </>
        )}
      </Box>
      {detail && (
        <EventDetailsDialog
          event={detail}
          currentUserPubkey={currentUserPubkey}
          onClose={() => setDetail(null)}
        />
      )}
    </Box>
  );
}
