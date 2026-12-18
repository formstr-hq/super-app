import { parseCalendarEvent } from "@formstr/calendar-sdk";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { SnackbarProvider } from "notistack";
import { afterEach, describe, it, expect, vi } from "vitest";

const fetchPublicEvents = vi.hoisted(() => vi.fn());
vi.mock(import("../lib/calendar/publicEvents"), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, fetchPublicDirectory: fetchPublicEvents };
});

const calStore = {
  events: [] as ReturnType<typeof parseCalendarEvent>[],
  calendars: [],
  error: null,
  selectedDate: new Date(2026, 5, 1),
  setSelectedDate: vi.fn(),
  fetchEvents: vi.fn(),
  fetchCalendars: vi.fn(),
  createEvent: vi.fn(),
  updateEvent: vi.fn(),
  createCalendar: vi.fn(),
  updateCalendar: vi.fn(),
  deleteCalendar: vi.fn(),
  deleteEvent: vi.fn(),
};

const bookingState = {
  schedulingPages: [],
  requests: [] as Array<{ status: string }>,
  fetchAll: vi.fn(),
};

vi.mock("../stores", () => ({
  useCalendarStore: (sel?: (s: typeof calStore) => unknown) => (sel ? sel(calStore) : calStore),
  useAuthStore: (sel: (s: { pubkey: string }) => unknown) => sel({ pubkey: "pk" }),
  useBookingStore: (sel: (s: typeof bookingState) => unknown) => sel(bookingState),
}));

const invState = {
  invitations: [
    {
      wrapId: "w1",
      eventCoordinate: "31923:a:d",
      authorPubkey: "a",
      kind: 31923,
      receivedAt: 0,
      rsvp: undefined,
      event: { title: "Team Sync", begin: Date.now() + 3600000 },
    },
  ],
  start: vi.fn(),
  markRsvp: vi.fn(),
  dismiss: vi.fn(),
};
vi.mock("../stores/invitationsStore", () => ({
  useInvitationsStore: (sel: (s: typeof invState) => unknown) => sel(invState),
}));

import { CalendarPage } from "./CalendarPage";

const renderPage = () =>
  render(
    <SnackbarProvider>
      <CalendarPage />
    </SnackbarProvider>,
  );

afterEach(() => {
  cleanup();
  calStore.events = [];
  localStorage.removeItem("formstr:public-event-categories:pk");
});

describe("CalendarPage view switching", () => {
  it("shows the calendar by default (not the invitation list)", () => {
    renderPage();
    expect(screen.getByRole("button", { name: /new event/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /back to calendar/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "List" }));
    fireEvent.click(screen.getByRole("button", { name: /new event/i }));
    expect(screen.getByRole("dialog", { name: /new event/i })).toBeInTheDocument();
  });

  it("shows private events in the month grid and leaves public browsing in the sidebar", () => {
    const start = new Date(2026, 5, 10, 12).getTime() / 1000;
    calStore.events = [
      { kind: 31923, title: "Public meetup" },
      { kind: 32678, title: "Private meeting" },
    ].map(({ kind, title }) =>
      parseCalendarEvent({
        kind,
        id: String(kind),
        pubkey: "pk",
        sig: "",
        created_at: start,
        content: "",
        tags: [
          ["d", String(kind)],
          ["title", title],
          ["start", String(start)],
        ],
      }),
    );
    renderPage();
    expect(screen.getByText("Private meeting")).toBeVisible();
    expect(screen.queryByText("Public meetup")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /show all public/i })).toBeNull();
    expect(screen.getByRole("button", { name: "Public Events" })).toBeVisible();
  });

  it("browses public events by category and date, opens details, and returns to the calendar", async () => {
    const published = parseCalendarEvent({
      kind: 31923,
      id: "ev1",
      pubkey: "host",
      sig: "",
      created_at: 1,
      content: "",
      tags: [
        ["d", "meetup"],
        ["title", "Tech meetup"],
        ["t", "technology"],
        ["location", "Pune"],
      ],
    });
    const now = Date.now();
    fetchPublicEvents.mockResolvedValue({
      events: [
        { ...published, begin: now + 100000, end: now + 200000 },
        ...[-1, 1].map((offset) => ({
          ...published,
          title: "Book club",
          categories: ["books"],
          location: [],
          id: `book-${offset}`,
          eventId: `book-${offset}`,
          begin: now + offset * 100000,
          end: now + offset * 100000 + 60000,
        })),
        {
          ...published,
          id: "past",
          eventId: "ev2",
          title: "Past meetup",
          begin: now - 200000,
          end: now - 100000,
        },
      ],
      calendars: [
        {
          address: "31924:host:work",
          title: "Local meetups",
          members: new Set(["31923:host:meetup"]),
        },
      ],
    });
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Public Events" }));
    expect(screen.getByRole("tab", { name: "Discover" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("button", { name: /local meetups 1 event/i })).toBeVisible();
    expect(screen.getByRole("button", { name: /pune 2 events/i })).toBeVisible();
    const eventsTab = () => screen.getByRole("tab", { name: "Events" });
    fireEvent.click(eventsTab());
    expect(screen.queryByText("Tech meetup")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Browse categories" }));
    fireEvent.click(screen.getByRole("button", { name: /tech 2 events/i }));
    expect(screen.getByRole("tab", { name: "Discover" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    fireEvent.click(eventsTab());
    expect(screen.queryByText("Book club")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /tech meetup/i }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Tech meetup");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Past" }));
    expect(screen.getByRole("button", { name: /past meetup/i })).toBeVisible();
    expect(screen.queryByText("Tech meetup")).toBeNull();
    expect(screen.queryByText("Book club")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /back to calendar/i }));
    fireEvent.click(screen.getByRole("button", { name: "Public Events" }));
    fireEvent.click(await screen.findByRole("button", { name: /tech 2 events/i }));
    fireEvent.click(screen.getByRole("button", { name: "Subscribed", pressed: true }));
    fireEvent.click(eventsTab());
    expect(screen.getByRole("button", { name: "Browse categories" })).toBeVisible();
    expect(screen.queryByText("Tech meetup")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /back to calendar/i }));
    expect(screen.getByRole("button", { name: /new event/i })).toBeVisible();
  });

  it("opens the invitations view from the rail and returns", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /invitations/i }));
    expect(screen.getByText(/invitations · 1/i)).toBeInTheDocument();
    expect(screen.getByText("Team Sync")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /new event/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /back to calendar/i }));
    expect(screen.getByRole("button", { name: /new event/i })).toBeInTheDocument();
  });
});
