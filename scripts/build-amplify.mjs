import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = resolve(projectRoot, "dist");

await mkdir(outputDirectory, { recursive: true });

const publicFiles = ["index.html", "styles.css", "app.js", "aws-chat-client.js", "emoji-data.js", "robots.txt", "sitemap.xml", "llms.txt", "favicon.svg", "social-card.svg", "social-card.png", "config.js"];
for (const file of publicFiles.filter(file => file !== "config.js")) {
  await copyFile(resolve(projectRoot, file), resolve(outputDirectory, file));
}

const chatApiUrl = process.env.USAA_CHAT_API_URL?.trim() || "";
const eventsApiId = process.env.USAA_EVENTS_API_ID?.trim() || "";
const region = process.env.USAA_AWS_REGION?.trim() || "ap-south-1";
const environment = process.env.USAA_ENVIRONMENT?.trim().toLowerCase() || "";
if (Boolean(chatApiUrl) !== Boolean(eventsApiId)) {
  throw new Error("Set both USAA_CHAT_API_URL and USAA_EVENTS_API_ID, or neither.");
}
if (environment === "production" && (!chatApiUrl || !eventsApiId)) {
  throw new Error("Production builds require USAA_CHAT_API_URL and USAA_EVENTS_API_ID.");
}

const localConfigPath = resolve(projectRoot, "config.js");
const outputConfigPath = resolve(outputDirectory, "config.js");
if (chatApiUrl && eventsApiId) {
  const publicConfig = { chatApiUrl, eventsApiId, region };
  await writeFile(outputConfigPath, `window.USAA_CONFIG = ${JSON.stringify(publicConfig)};\n`, "utf8");
} else {
  try {
    await copyFile(localConfigPath, outputConfigPath);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    await writeFile(
      outputConfigPath,
      'window.USAA_CONFIG = { chatApiUrl: "", eventsApiId: "", region: "ap-south-1" };\n',
      "utf8"
    );
  }
}

await mkdir(resolve(outputDirectory, "guides"), { recursive: true });
await copyFile(
  resolve(projectRoot, "guides", "index.html"),
  resolve(outputDirectory, "guides", "index.html")
);

for (const file of [
  "guides/watch-party/index.html",
  "guides/spoiler-chat/index.html",
  "guides/start-an-anime-club/index.html",
  "guides/anime-watch-order/index.html",
  "guides/anime-discussion-questions/index.html",
  "guides/emoji-chat-reactions/index.html",
  "privacy/index.html",
  "terms/index.html",
  "community-guidelines/index.html",
  "moderation/index.html"
]) {
  const destination = resolve(outputDirectory, file);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(resolve(projectRoot, file), destination);
}

console.log(`Amplify static output ready: ${outputDirectory}`);


