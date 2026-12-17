const { AppError } = require("../utils/appError");

async function searchExternalSources(query) {
  if (!process.env.TAVILY_API_KEY) {
    throw new AppError(503, "External research is enabled, but TAVILY_API_KEY is not configured on the backend.");
  }
  let response;
  try {
    response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: process.env.TAVILY_API_KEY,
        query,
        topic: "general",
        search_depth: "basic",
        max_results: 5,
        include_answer: false,
      }),
      signal: AbortSignal.timeout(Number(process.env.RESEARCH_TIMEOUT_MS || 15000)),
    });
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      throw new AppError(504, "External research timed out. Please try again.");
    }
    throw new AppError(502, "Could not connect to the external research provider.");
  }
  if (!response.ok) {
    const status = response.status;
    console.error("External research provider returned an error:", status, (await response.text()).slice(0, 500));
    throw new AppError(status === 429 || status >= 500 ? 503 : 502, "The external research provider could not complete the search.");
  }
  let payload;
  try { payload = await response.json(); } catch { throw new AppError(502, "The external research provider returned invalid data."); }
  return (Array.isArray(payload.results) ? payload.results : []).slice(0, 5).map((item) => ({
    title: String(item.title || "Untitled source").slice(0, 300),
    url: String(item.url || ""),
    content: String(item.content || "").slice(0, 3000),
    publishedDate: item.published_date || null,
  })).filter((item) => /^https:\/\//.test(item.url));
}

module.exports = { searchExternalSources };
