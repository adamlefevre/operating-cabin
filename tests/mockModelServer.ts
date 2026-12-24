// A local OpenAI-compatible server that plays back scripted replies, so tests need no network.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type Reply = { text: string } | { tool: string; input: unknown };

export async function startMockModel(replies: Reply[]) {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    const reply = replies.shift() ?? { text: "Done." };
    const id = `call_${requests.length}`;
    const delta =
      "text" in reply
        ? { role: "assistant", content: reply.text }
        : {
            role: "assistant",
            tool_calls: [
              { index: 0, id, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.input) } },
            ],
          };
    const base = { id, object: "chat.completion.chunk", created: 0, model: "mock" };
    const finish = "text" in reply ? "stop" : "tool_calls";
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
    res.write(
      `data: ${JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: finish }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      })}\n\n`
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    close: () => new Promise((closed) => server.close(closed)),
  };
}
