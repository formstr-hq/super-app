import { Box, ButtonBase, CircularProgress, IconButton, useTheme } from "@mui/material";
import { Plus, X } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";

import { useAgentStore } from "./agentStore";
import { tabTitle, type ConversationTab } from "./conversationTabState";

/**
 * Open conversations as tabs on a quiet surface rail, under the Conversations
 * header. The chat icon still opens every conversation; these are the ones
 * being worked in. Closing a tab only closes the view.
 */
export function ConversationTabs({
  onNew,
  disabled,
}: {
  onNew: (anchor: HTMLElement) => void;
  disabled?: boolean;
}) {
  const tabs = useAgentStore((s) => s.tabs);
  const activeKey = useAgentStore((s) => s.activeTabKey);
  const live = useAgentStore((s) => s.live);
  const status = useAgentStore((s) => s.status);
  const selectTab = useAgentStore((s) => s.selectTab);
  const closeTab = useAgentStore((s) => s.closeTab);
  const mode = useTheme().palette.mode;
  const ready = mode === "dark" ? "#60A5FA" : "#2563EB";
  const readyRing = mode === "dark" ? "rgba(96, 165, 250, 0.18)" : "rgba(37, 99, 235, 0.16)";
  const scrollRef = useRef<HTMLDivElement>(null);

  const isWorking = (tab: ConversationTab) =>
    !!tab.sessionId &&
    (live.some((l) => l.sessionId === tab.sessionId && l.busy) ||
      (tab.key === activeKey && status === "working"));

  useEffect(() => {
    const el = scrollRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeKey, tabs.length]);

  const move = (fromKey: string, dir: 1 | -1 | "first" | "last") => {
    const index = tabs.findIndex((t) => t.key === fromKey);
    if (index === -1 || tabs.length === 0) return;
    const next =
      dir === "first"
        ? tabs[0]
        : dir === "last"
          ? tabs[tabs.length - 1]
          : tabs[(index + dir + tabs.length) % tabs.length];
    if (!next || next.key === fromKey) return;
    void selectTab(next.key);
    const focusNext = () => {
      const el = Array.from(
        scrollRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [],
      ).find((tab) => tab.dataset.tabKey === next.key);
      el?.focus();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(focusNext);
    else focusNext();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[role="tab"]');
    const key = target?.dataset.tabKey ?? activeKey;
    if (!key) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      move(key, 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      move(key, -1);
    } else if (e.key === "Home") {
      e.preventDefault();
      move(key, "first");
    } else if (e.key === "End") {
      e.preventDefault();
      move(key, "last");
    }
  };

  if (!tabs.length) return null;

  return (
    <Box
      sx={{
        flexShrink: 0,
        bgcolor: "background.paper",
        borderBottom: 1,
        borderColor: "divider",
      }}
    >
      <Box
        sx={{
          maxWidth: 780,
          width: "100%",
          mx: "auto",
          px: { xs: 1.5, sm: 2.5 },
          pt: 0.5,
          display: "flex",
          alignItems: "flex-end",
          gap: "2px",
          boxSizing: "border-box",
        }}
      >
        <Box
          ref={scrollRef}
          role="tablist"
          aria-label="Open conversations"
          onKeyDown={onKeyDown}
          sx={{
            display: "flex",
            alignItems: "flex-end",
            gap: "3px",
            flex: 1,
            minWidth: 0,
            pt: 1,
            overflowX: "auto",
            scrollbarWidth: "none",
            "&::-webkit-scrollbar": { display: "none" },
          }}
        >
          {tabs.map((tab) => {
            const active = tab.key === activeKey;
            const working = isWorking(tab);
            const title = tabTitle(tab);
            const closable = tabs.length > 1;
            return (
              <Box
                key={tab.key}
                className="karm-conv-tab"
                sx={{
                  position: "relative",
                  display: "flex",
                  alignItems: "center",
                  flex: "0 0 auto",
                  minWidth: 108,
                  maxWidth: { xs: 158, md: 202 },
                  height: active ? 38 : 36,
                  mb: active ? "-1px" : 0,
                  border: "1px solid transparent",
                  borderTopLeftRadius: 8,
                  borderTopRightRadius: 8,
                  ...(active
                    ? {
                        borderColor: "divider",
                        borderBottomColor: "background.default",
                        bgcolor: "background.default",
                        boxShadow: "inset 0 2px 0 var(--fs-accent)",
                      }
                    : { bgcolor: "transparent" }),
                  zIndex: active ? 2 : 1,
                  transition: "background-color .12s ease, color .12s ease",
                  "&:hover": { bgcolor: active ? "background.default" : "action.hover" },
                  "&:hover .karm-tab-close, &:focus-within .karm-tab-close": { opacity: 1 },
                  "@media (hover: none)": {
                    "& .karm-tab-close": { opacity: 0.55 },
                  },
                }}
              >
                <ButtonBase
                  role="tab"
                  data-tab-key={tab.key}
                  aria-selected={active}
                  title={title + (tab.unread ? " · Response ready" : working ? " · Working…" : "")}
                  onClick={() => void selectTab(tab.key)}
                  sx={{
                    flex: 1,
                    minWidth: 0,
                    height: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "flex-start",
                    gap: "6px",
                    pl: "12px",
                    pr: "2px",
                    border: 0,
                    bgcolor: "transparent",
                    color: active ? "text.primary" : "text.secondary",
                    fontFamily: "inherit",
                    fontSize: 13.5,
                    fontWeight: active ? 600 : 400,
                    textAlign: "left",
                    textTransform: "none",
                    "&:hover": { bgcolor: "transparent" },
                  }}
                >
                  <Box
                    component="span"
                    sx={{
                      flex: 1,
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {title}
                  </Box>
                  <Box
                    component="span"
                    sx={{
                      width: 12,
                      height: 12,
                      flexShrink: 0,
                      display: "grid",
                      placeItems: "center",
                    }}
                  >
                    {tab.unread ? (
                      <Box
                        component="span"
                        role="status"
                        aria-label="Response ready"
                        title="Response ready"
                        sx={{
                          width: 7,
                          height: 7,
                          borderRadius: "50%",
                          bgcolor: ready,
                          boxShadow: `0 0 0 3px ${readyRing}`,
                        }}
                      />
                    ) : working ? (
                      <CircularProgress
                        size={10}
                        thickness={5}
                        aria-label="Working"
                        sx={{ color: "text.secondary", opacity: 0.75 }}
                      />
                    ) : null}
                  </Box>
                </ButtonBase>
                {closable && (
                  <IconButton
                    className="karm-tab-close"
                    size="small"
                    aria-label={`Close ${title}`}
                    title="Close tab"
                    onClick={() => void closeTab(tab.key)}
                    sx={{
                      width: 20,
                      height: 20,
                      minWidth: 20,
                      p: 0,
                      mr: "6px",
                      color: "text.secondary",
                      opacity: active ? 0.75 : 0,
                      transition: "opacity .12s ease, background-color .12s ease",
                      "&:hover": { bgcolor: "action.hover", color: "text.primary", opacity: 1 },
                      "&:focus-visible": { opacity: 1 },
                    }}
                  >
                    <X size={13} strokeWidth={2.2} />
                  </IconButton>
                )}
              </Box>
            );
          })}
        </Box>
        <IconButton
          onClick={(e) => onNew(e.currentTarget)}
          disabled={disabled}
          aria-label="New conversation"
          title="New conversation"
          size="small"
          sx={{
            width: 30,
            height: 30,
            mb: "4px",
            borderRadius: "7px",
            color: "text.secondary",
            "&:hover": { bgcolor: "action.hover", color: "text.primary" },
          }}
        >
          <Plus size={16} />
        </IconButton>
      </Box>
    </Box>
  );
}
