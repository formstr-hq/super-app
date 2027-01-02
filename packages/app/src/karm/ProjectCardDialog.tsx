import type { BoardBot } from "@formstr/concord/board";
import type { KanbanBoard } from "@formstr/kanban-team";
import {
  Box,
  Button,
  Dialog,
  DialogContent,
  IconButton,
  Link,
  MenuItem,
  Select,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { FileText, Globe, Trash2, X } from "lucide-react";
import { Fragment, useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { AccountName, AccountsShown, AuthorName, type Account } from "./accounts";
import { useAgentPlace } from "./AgentMenu";
import { useAgentStore } from "./agentStore";
import { CardAsks } from "./AskPanel";
import { AssignDialog } from "./AssignDialog";
import { Assignees } from "./assignees";
import {
  CardWritesContext,
  giveCard,
  hasFindings,
  listDocs,
  removeCopy,
  replyToCard as tellAgent,
  useCardActivity,
  useReviewerAsking,
  type CardLink,
  type CardWrites,
  type DocInfo,
  type ProjectCard,
} from "./boards";
import { CardMediaList } from "./CardMedia";
import { ColumnsContext, isFinished } from "./columns";
import { ago } from "./ConversationList";
import { Markdown } from "./Markdown";
import { ActivityLabel } from "./ProjectBoard";
import { EditableText, message, notSaved, Problem, Section } from "./projectParts";
import type { Project } from "./projects";
import { PublishStatus } from "./PublishStatus";
import { ReviewDialog } from "./ReviewDialog";
import { TagBot, useBotTag } from "./TagBot";

const FIX_FINDINGS = "Fix what the review found.";

const linkSource = (l: CardLink) => {
  if (l.kind === "doc") return "Doc in this project";
  const host = URL.canParse(l.target) ? new URL(l.target).hostname : l.target;
  return host === "pages.formstr.app" ? "Formstr Page" : host;
};

function LinkDialog({
  project,
  onLink,
  onClose,
}: {
  project: Pick<Project, "id"> & Partial<Project>;
  onLink: (target: string, title?: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const { away } = useContext(CardWritesContext);
  const [docs, setDocs] = useState<DocInfo[]>([]);
  const [address, setAddress] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (away) return;
    listDocs(project.id).then(setDocs, (e) => setProblem(message(e)));
  }, [project.id, away]);
  const pick = (target: string, title?: string) =>
    onLink(target, title).then(onClose, (e) => setProblem(message(e)));
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const a = address.trim();
            void pick(/^[a-z][a-z\d+.-]*:/i.test(a) ? a : `https://${a}`);
          }}
        >
          <Box sx={{ display: "flex", gap: 1, alignItems: "flex-start" }}>
            <TextField
              fullWidth
              autoFocus
              size="small"
              label="Web address or Formstr Page"
              placeholder="https://"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
            <Button type="submit" variant="contained" disabled={!address.trim()}>
              Link
            </Button>
          </Box>
        </form>
        <Problem text={problem} />
        {docs.length > 0 && (
          <Section title="Docs in this project">
            <Box sx={{ maxHeight: 280, overflowY: "auto" }}>
              {docs.map((d) => (
                <MenuItem key={d.path} onClick={() => void pick(d.path)} sx={{ px: 1 }}>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography noWrap sx={{ fontSize: 14.5 }}>
                      {d.title}
                    </Typography>
                    <Typography noWrap sx={{ fontSize: 12.5, color: "text.secondary" }}>
                      {d.path}
                    </Typography>
                  </Box>
                </MenuItem>
              ))}
            </Box>
          </Section>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Every account a card names. */
const accountsOn = (card: ProjectCard): Account[] =>
  [
    card.author?.account,
    ...(card.editors ?? []).map((e) => e.account),
    card.runFor,
    card.review?.account,
    ...card.links.map((l) => l.account),
    ...card.comments.map((c) => c.account),
  ].filter((a) => a !== undefined);

/** One card: the task, what it links to, what happened, and what you can do next. */
export function ProjectCardDialog({
  project,
  card,
  onMove,
  onOpenDoc,
  onClose,
  onGive: customGive,
  onAskReview: customAskReview,
  board,
  projectFolder,
  me,
  loadPeople,
  bots = [],
}: {
  project: Pick<Project, "id"> & Partial<Project>;
  card: ProjectCard;
  onMove: (column: string) => Promise<unknown>;
  onOpenDoc: (path: string) => void;
  onClose: () => void;
  /** Run on the connected computer when this card is only on a shared board here. */
  onGive?: (agent?: string, model?: string, folder?: string) => Promise<unknown>;
  /** The board, if it's shared: teammates may let you use their computers. */
  board?: () => Promise<KanbanBoard>;
  /** The connected computer's saved folder for this shared project, if it already has one. */
  projectFolder?: string;
  /** The account work here is done as. */
  me?: string;
  /** Everyone on the project, if it's shared: the card can be assigned to them. */
  loadPeople?: () => Promise<string[]>;
  onAskReview?: (agent: string, instructions: string, folder?: string) => Promise<void>;
  /** People's bots in the organization it's in. */
  bots?: BoardBot[];
}) {
  const phone = useMediaQuery(useTheme().breakpoints.down("sm"));
  const {
    updateCard,
    commentOnCard,
    linkToCard,
    unlinkFromCard,
    deleteCard,
    assignCard,
    replyToCard = tellAgent,
    away,
  } = useContext(CardWritesContext);
  const navigate = useNavigate();
  const agents = useAgentStore((s) => s.agents);
  const openConversation = useAgentStore((s) => s.openConversation);
  const activity = useCardActivity()(card);
  const reviewerAsking = useReviewerAsking(card);
  const [title, setTitle] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [bot, setBot] = useState<BoardBot>();
  const botTag = useBotTag(bot);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [linking, setLinking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [askingReview, setAskingReview] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [removingCopy, setRemovingCopy] = useState(false);
  /** A teammate's computer took the card; what it does shows up on it. */
  const [asked, setAsked] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const agentName = card.agentName ?? agents.find((a) => a.id === card.agent)?.name ?? "the agent";
  const placeHere = useAgentPlace(card.agent);
  // Without a conversation here it runs on another computer.
  const agentPlace = card.sessionId ? placeHere : null;
  const attempt = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setSaved(false);
    setProblem(null);
    try {
      await what();
      setSaved(true);
      return true;
    } catch (e) {
      setProblem(notSaved(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const saveTitle = async () => {
    const next = title?.trim();
    if (!next || next === card.title) return setTitle(null);
    if (await attempt(() => updateCard(project.id, card.id, { title: next }))) setTitle(null);
  };
  const say = async (send: CardWrites["commentOnCard"]) => {
    const said = text.trim() || (send === replyToCard && findings ? FIX_FINDINGS : "");
    if (!said) return box.current?.focus();
    if (await attempt(() => send(project.id, card.id, said))) setText("");
  };
  const askBot = async () => {
    const said = text.trim();
    if (!said || !bot) return box.current?.focus();
    const ask = () => commentOnCard(project.id, card.id, `${botTag} ${said}`, [bot.pubkey]);
    if (await attempt(ask)) {
      setText("");
      setBot(undefined);
    }
  };
  const open = (sessionId: string, agent?: string) => {
    navigate("/agent");
    void openConversation(sessionId, project.folder, agent);
  };
  const give = customGive
    ? customGive
    : away
      ? undefined
      : (agent?: string, model?: string) => giveCard(project.id, card.id, agent, model);

  const columns = useContext(ColumnsContext);
  const finished = isFinished(columns, card.column);
  const findings = hasFindings(card);
  // Your agent can work on somebody else's card, but where it stands is up to them.
  const others = card.assignees ?? [];
  const notMine = !!me && others.length > 0 && !others.includes(me);
  const reviewing = card.column === "review" && !activity;
  // Its conversation can take a message whenever the agent isn't in the middle of one.
  const canReply = !!card.sessionId && !activity && !finished;

  return (
    <AccountsShown.Provider value={accountsOn(card)}>
      <Dialog
        open
        onClose={onClose}
        fullWidth
        maxWidth="sm"
        fullScreen={phone}
        aria-label={card.title}
      >
        <DialogContent sx={{ px: { xs: 2, sm: 3 } }}>
          <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
            <TextField
              variant="standard"
              multiline
              fullWidth
              value={title ?? card.title}
              onChange={(e) => setTitle(e.target.value.replace(/\n/g, " "))}
              onBlur={() => void saveTitle()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  (e.target as HTMLElement).blur();
                }
              }}
              slotProps={{
                input: { disableUnderline: title === null, sx: { fontSize: 20, fontWeight: 600 } },
                htmlInput: { "aria-label": "Title", maxLength: 200 },
              }}
            />
            <IconButton onClick={() => setDeleting(true)} aria-label="Delete card" title="Delete">
              <Trash2 size={17} />
            </IconButton>
            <IconButton onClick={onClose} aria-label="Close" title="Close">
              <X size={18} />
            </IconButton>
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1.25, mt: 1 }}>
            <Select
              size="small"
              value={card.column}
              disabled={busy}
              onChange={(e) => {
                const to = e.target.value;
                void attempt(() => onMove(to));
              }}
              inputProps={{ "aria-label": "Column" }}
              sx={{ fontSize: 14 }}
            >
              {columns.map((c) => (
                <MenuItem key={c.id} value={c.id}>
                  {c.name}
                </MenuItem>
              ))}
            </Select>
            {card.agent && (
              <Typography sx={{ fontSize: 14 }}>
                {agentPlace ?? agentName}
                {card.model && ` · ${card.model}`}
                {card.runFor && (
                  <>
                    {" for "}
                    <AccountName account={card.runFor} />
                  </>
                )}
              </Typography>
            )}
            <PublishStatus card={card} />
            <ActivityLabel activity={activity} />
            {card.sessionId && (
              <Button size="small" onClick={() => open(card.sessionId!, card.agent)}>
                {activity === "asking" && !reviewerAsking
                  ? "Open conversation to answer"
                  : "Open conversation"}
              </Button>
            )}
            {card.review && (
              <Button size="small" onClick={() => open(card.review!.sessionId, card.review!.agent)}>
                {reviewerAsking ? "Open review to answer" : "Open review"}
              </Button>
            )}
          </Box>
          {card.copy && (
            <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1, mt: 1 }}>
              <Typography
                title={card.copy.removed ? undefined : card.copy.folder}
                sx={{ fontSize: 13, color: "text.secondary", overflowWrap: "anywhere" }}
              >
                {card.copy.removed ? "Its work is" : "Worked on in its own copy of the code,"} on
                the branch <code>{card.copy.branch}</code>
              </Typography>
              {!card.copy.removed && !activity && (
                <Button
                  size="small"
                  color="inherit"
                  disabled={busy}
                  onClick={() => setRemovingCopy(true)}
                >
                  Remove copy
                </Button>
              )}
            </Box>
          )}
          <Assignees
            card={card}
            me={me}
            loadPeople={loadPeople}
            busy={busy}
            onAssign={(person, on) =>
              void attempt(() => assignCard(project.id, card.id, person, on))
            }
          />
          <CardAsks projectId={project.id} cardId={card.id} />
          {(card.author || !!card.editors?.length) && (
            <Typography sx={{ fontSize: 12.5, color: "text.secondary", mt: 1 }}>
              {card.author && (
                <>
                  Added by <AuthorName author={card.author} />
                </>
              )}
              {card.editors?.map((e, i) => (
                <Fragment key={i}>
                  {i > 0 ? ", " : card.author ? " · changed by " : "Changed by "}
                  <AuthorName author={e} />
                </Fragment>
              ))}
            </Typography>
          )}
          {card.review?.account && (
            <Typography sx={{ fontSize: 12.5, color: "text.secondary", mt: 0.5 }}>
              Review by {agents.find((a) => a.id === card.review?.agent)?.name ?? "an agent"}, asked
              for by <AccountName account={card.review.account} />
            </Typography>
          )}
          <Problem text={problem} />
          {(busy || saved) && (
            <Typography role="status" sx={{ fontSize: 13, color: "text.secondary", mt: 1 }}>
              {busy ? "Saving…" : "Saved"}
            </Typography>
          )}

          {asked && (
            <Typography role="status" sx={{ fontSize: 13, color: "text.secondary", mt: 1 }}>
              {asked} has the card. What its agent does shows up here.
            </Typography>
          )}

          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mt: 2 }}>
            {reviewing && (
              <Button
                variant="contained"
                disabled={busy}
                onClick={() => void attempt(() => onMove("done"))}
              >
                Accept, move to Done
              </Button>
            )}
            {(give || board) && !activity && !finished && !reviewing && (
              <Button
                variant={card.agent ? "outlined" : "contained"}
                disabled={busy || (agents.length === 0 && !board)}
                onClick={() => setAssigning(true)}
              >
                {card.agent ? "Start again with an agent" : "Give to an agent"}
              </Button>
            )}
            {(!away || !!customAskReview) &&
              !activity &&
              (card.column === "review" || card.column === "doing") && (
                <Button
                  variant="outlined"
                  disabled={busy || agents.length === 0}
                  onClick={() => setAskingReview(true)}
                >
                  {card.review ? "Ask for another review" : "Ask for a review"}
                </Button>
              )}
          </Box>

          {notMine && !finished && (give || board) && (
            <Typography sx={{ fontSize: 13, color: "text.secondary", mt: 1 }}>
              This card isn’t assigned to you, so your agents can work on it but won’t move it.
            </Typography>
          )}

          <EditableText
            title="Details"
            text={card.description}
            empty={
              away
                ? "No details."
                : "No details. If you give this card to an agent, they’re its task."
            }
            onSave={(description) => updateCard(project.id, card.id, { description })}
          />

          <Section
            title="Links"
            action={
              <Button size="small" onClick={() => setLinking(true)}>
                Add link
              </Button>
            }
          >
            {card.links.map((l) => (
              <Box key={l.id} sx={{ display: "flex", alignItems: "center", gap: 1, py: 0.5 }}>
                {l.kind === "doc" ? <FileText size={16} /> : <Globe size={16} />}
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  {l.kind === "doc" && away ? (
                    <Typography sx={{ fontSize: 14.5, overflowWrap: "anywhere" }}>
                      {l.title ?? l.target}
                    </Typography>
                  ) : l.kind === "doc" ? (
                    <Link
                      component="button"
                      onClick={() => onOpenDoc(l.target)}
                      sx={{ fontSize: 14.5, textAlign: "left" }}
                    >
                      {l.title ?? l.target}
                    </Link>
                  ) : (
                    <Link
                      href={l.target}
                      target="_blank"
                      rel="noreferrer noopener"
                      sx={{ fontSize: 14.5, overflowWrap: "anywhere" }}
                    >
                      {l.title ?? l.target}
                    </Link>
                  )}
                  <Typography sx={{ fontSize: 12.5, color: "text.secondary" }}>
                    {l.kind === "doc" && away ? "This doc is on the computer" : linkSource(l)}
                    {l.account && (
                      <>
                        {" · added by "}
                        <AccountName account={l.account} />
                      </>
                    )}
                  </Typography>
                </Box>
                <IconButton
                  size="small"
                  aria-label={`Remove link ${l.title ?? l.target}`}
                  title="Remove link"
                  onClick={() => void attempt(() => unlinkFromCard(project.id, card.id, l.id))}
                >
                  <X size={14} />
                </IconButton>
              </Box>
            ))}
            {card.links.length === 0 && (
              <Typography color="text.secondary" sx={{ fontSize: 14 }}>
                Docs, Formstr Pages or web addresses that belong with this.
              </Typography>
            )}
          </Section>

          <Section title="Progress">
            {card.comments.map((c) => (
              <Box key={c.id} sx={{ py: 1, borderTop: 1, borderColor: "divider" }}>
                <Markdown text={c.text} />
                <CardMediaList
                  projectId={project.id}
                  cardId={card.id}
                  commentId={c.id}
                  media={c.media}
                  away={away}
                />
                <Typography sx={{ fontSize: 12.5, color: "text.secondary", mt: 0.25 }}>
                  {c.account ? (
                    <AuthorName
                      author={{ agent: c.by === "person" ? undefined : c.name, account: c.account }}
                    />
                  ) : (
                    c.name
                  )}{" "}
                  · {ago(c.at)}
                </Typography>
              </Box>
            ))}
            <TextField
              fullWidth
              multiline
              maxRows={8}
              size="small"
              inputRef={box}
              placeholder={reviewing && canReply ? "What should change?" : "Write a comment…"}
              value={text}
              onChange={(e) => setText(e.target.value)}
              slotProps={{ htmlInput: { "aria-label": "Comment" } }}
              sx={{ mt: 1 }}
            />
            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1, mt: 1 }}>
              {bot && (
                <Button
                  size="small"
                  variant="outlined"
                  disabled={busy || !text.trim()}
                  onClick={() => void askBot()}
                >
                  Ask
                </Button>
              )}
              {canReply && !bot && (
                <Button
                  size="small"
                  variant="outlined"
                  disabled={busy}
                  onClick={() => void say(replyToCard)}
                >
                  {findings && !text.trim()
                    ? `Send review to ${agentName}`
                    : reviewing
                      ? "Ask for changes"
                      : `Send to ${agentName}`}
                </Button>
              )}
              {!bot && (
                <Button
                  size="small"
                  color="inherit"
                  disabled={busy || !text.trim()}
                  onClick={() => void say(commentOnCard)}
                >
                  {away ? "Comment" : "Just comment"}
                </Button>
              )}
              {!finished && <TagBot bots={bots} chosen={bot} me={me} onChoose={setBot} />}
            </Box>
          </Section>
        </DialogContent>

        {assigning && (
          <AssignDialog
            projectId={away ? undefined : project.id}
            cardId={card.id}
            onGive={give}
            board={board}
            savedFolder={projectFolder}
            onAsked={setAsked}
            onClose={() => setAssigning(false)}
          />
        )}
        {askingReview && (
          <ReviewDialog
            projectId={project.id}
            card={card}
            onAsk={customAskReview}
            savedFolder={projectFolder}
            onClose={() => setAskingReview(false)}
          />
        )}
        {linking && (
          <LinkDialog
            project={project}
            onLink={(target, name) => linkToCard(project.id, card.id, target, name)}
            onClose={() => setLinking(false)}
          />
        )}
        <Dialog open={removingCopy} onClose={() => setRemovingCopy(false)}>
          <DialogContent>
            <Typography sx={{ fontWeight: 600, mb: 0.5 }}>Remove this card's copy?</Typography>
            <Typography sx={{ fontSize: 14, mb: 2, overflowWrap: "anywhere" }}>
              This deletes {card.copy?.folder}, with what git ignores there, such as installed
              packages and .env files. What's committed stays on its branch, and the copy is made
              again if work on the card goes on.
            </Typography>
            <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 1 }}>
              <Button color="inherit" onClick={() => setRemovingCopy(false)}>
                Keep it
              </Button>
              <Button
                color="error"
                variant="contained"
                onClick={() => {
                  setRemovingCopy(false);
                  void attempt(() => removeCopy(project.id, card.id));
                }}
              >
                Remove
              </Button>
            </Box>
          </DialogContent>
        </Dialog>
        <Dialog open={deleting} onClose={() => setDeleting(false)}>
          <DialogContent>
            <Typography sx={{ fontWeight: 600, mb: 0.5 }}>Delete this card?</Typography>
            <Typography sx={{ fontSize: 14, mb: 2 }}>
              Its comments go with it. Docs and conversations stay
              {card.copy && !card.copy.removed
                ? `, and so does its copy of the code, in ${card.copy.folder}`
                : ""}
              .
            </Typography>
            <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 1 }}>
              <Button color="inherit" onClick={() => setDeleting(false)}>
                Keep it
              </Button>
              <Button
                color="error"
                variant="contained"
                onClick={() => {
                  setDeleting(false);
                  void attempt(() => deleteCard(project.id, card.id)).then((ok) => ok && onClose());
                }}
              >
                Delete
              </Button>
            </Box>
          </DialogContent>
        </Dialog>
      </Dialog>
    </AccountsShown.Provider>
  );
}
