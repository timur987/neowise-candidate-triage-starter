import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { classify } from "./mock-ai.mjs";

const TIMEOUT_MS = 300;

const html = await readFile(new URL("./index.html", import.meta.url));

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function getTimeoutGuard() {
  let timeoutId;
  const promise = new Promise((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error("Time is out")),
      TIMEOUT_MS
    );
  });
  return {
    promise,
    clear: () => clearTimeout(timeoutId),
  };
}

function getManualReviewResponse(response) {
  return json(response, 200, {"status":"manual_review","topic":null,"draft":null});
}

async function handleTriage(request, response) {
  // Combine JSON from chunks
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);

  // Handle incoming JSON
  const text = (() => {
    try {
      const { text: parsedText } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      return parsedText;
    } catch (error) {
      return null;
    }
  })()

  // Missing, non-string, empty or whitespace-only text is invalid input.
  if (typeof text !== "string" || !text.trim().length) {
    return json(response, 400, {"status":"invalid_input"});
  }

  // Classify
  let result = null;
  const guard = getTimeoutGuard();
  try {
    const interimResult = await Promise.race([
      classify(text),
      guard.promise,
    ]);
    result = JSON.parse(interimResult);
  } catch (error) {
    return getManualReviewResponse(response);
  } finally {
    guard.clear();
  }
  // Check the correctness of the LLM response
  if (
    ['delivery', 'pricing', 'other'].includes((result.topic ?? '').trim())
    && (result.draft ?? '').trim().length > 0) {
      return json(response, 200, {
        status: "ready",
        topic: result.topic,
        draft: result.draft,
      });
  } else {
    return getManualReviewResponse(response);
  }
}

createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html);
    return;
  }
  if (request.method !== "POST" || request.url !== "/api/triage") {
    return json(response, 404, { status: "not_found" });
  }
  try {
    await handleTriage(request, response);
  } catch {
    json(response, 500, { status: "server_error" });
  }
}).listen(Number(process.env.PORT || 3000), "127.0.0.1");
