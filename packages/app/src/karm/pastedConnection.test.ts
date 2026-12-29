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
      headers: { Authorization: "" },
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

it("a command survives being shown and read again", () => {
  for (const all of [
    ["a", "b c", 'say "hi"', "", "it's"],
    ["C:\\Program Files\\x.exe", "-y"],
  ])
    expect(words(line(all[0], all.slice(1)))).toEqual(all);
});
