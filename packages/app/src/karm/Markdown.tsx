import { Box } from "@mui/material";
import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * The agent writes markdown (headings, lists, code, tables). Rendered without
 * raw HTML, so a reply can't inject markup into the app.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <Box
      sx={{
        fontSize: 14.5,
        lineHeight: 1.55,
        overflowWrap: "anywhere",
        "& > :first-of-type": { mt: 0 },
        "& > :last-child": { mb: 0 },
        "& p": { my: 0.75 },
        "& h1, & h2, & h3, & h4": { fontSize: 15.5, fontWeight: 650, mt: 1.5, mb: 0.5 },
        "& ul, & ol": { pl: 2.5, my: 0.75 },
        "& li": { my: 0.25 },
        "& a": { color: "primary.main" },
        "& code": {
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          fontSize: "0.86em",
          bgcolor: "action.hover",
          px: 0.5,
          py: 0.1,
          borderRadius: 0.75,
        },
        "& pre": {
          bgcolor: "action.hover",
          p: 1.25,
          borderRadius: 1.5,
          overflowX: "auto",
          my: 1,
          "& code": { bgcolor: "transparent", p: 0, fontSize: 12.5 },
        },
        "& blockquote": {
          borderLeft: 3,
          borderColor: "divider",
          pl: 1.25,
          ml: 0,
          color: "text.secondary",
        },
        "& table": { borderCollapse: "collapse", my: 1, display: "block", overflowX: "auto" },
        "& th, & td": { border: 1, borderColor: "divider", px: 1, py: 0.5, fontSize: 13 },
        "& hr": { border: 0, borderTop: 1, borderColor: "divider", my: 1.5 },
      }}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer noopener">
              {children}
            </a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </Box>
  );
});
