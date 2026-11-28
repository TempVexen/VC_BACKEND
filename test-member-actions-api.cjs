require("dotenv").config({ path: "apps/bot/.env" });

const apiBaseUrl =
  process.env.API_BASE_URL?.trim() ||
  "http://127.0.0.1:3001";

const secret =
  process.env.BOT_HEARTBEAT_SECRET?.trim();

const guildId =
  process.env.GUILD_ID?.trim();

async function main() {
  const url = new URL(
    "/api/bot/member-actions/pending",
    apiBaseUrl
  );

  url.searchParams.set("guildId", guildId);

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${secret}`
    }
  });

  console.log("STATUS:", response.status);
  console.log(
    "RESPUESTA:",
    await response.text()
  );
}

main().catch(console.error);
