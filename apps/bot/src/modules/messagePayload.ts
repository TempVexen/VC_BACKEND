import { EmbedBuilder, type APIEmbed } from "discord.js";

export type MessageVariables = Record<string, string | number | null | undefined>;

export type StoredEmbed = {
  title?: string;
  description?: string;
  color?: string | number;
  footer?: string;
  footerIconUrl?: string;
  author?: string;
  authorIconUrl?: string;
  image?: string;
  thumbnail?: string;
  timestamp?: boolean;
  fields?: Array<{ name?: string; value?: string; inline?: boolean }>;
};

export type StoredMessage = {
  type?: "text" | "embed";
  content?: string;
  embed?: StoredEmbed | Record<string, unknown>;
};

export function renderTemplate(value: string, variables: MessageVariables): string {
  return value.replace(/\{([a-z0-9_]+)\}/gi, (match, key: string) => {
    const replacement = variables[key];
    return replacement === null || replacement === undefined ? match : String(replacement);
  });
}

function renderOptional(value: unknown, variables: MessageVariables): string | undefined {
  return typeof value === "string" && value.trim() ? renderTemplate(value, variables) : undefined;
}

function colorNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffff) return value;
  if (typeof value === "string" && /^#?[0-9a-f]{6}$/i.test(value.trim())) {
    return Number.parseInt(value.trim().replace(/^#/, ""), 16);
  }
  return undefined;
}

export function buildEmbed(source: StoredEmbed | Record<string, unknown> | undefined, variables: MessageVariables): EmbedBuilder {
  const value = (source ?? {}) as StoredEmbed;
  const embed = new EmbedBuilder();
  const title = renderOptional(value.title, variables);
  const description = renderOptional(value.description, variables);
  const footer = renderOptional(value.footer, variables);
  const author = renderOptional(value.author, variables);
  const image = renderOptional(value.image, variables);
  const thumbnail = renderOptional(value.thumbnail, variables);
  const footerIconUrl = renderOptional(value.footerIconUrl, variables);
  const authorIconUrl = renderOptional(value.authorIconUrl, variables);
  const color = colorNumber(value.color);
  if (title) embed.setTitle(title.slice(0, 256));
  if (description) embed.setDescription(description.slice(0, 4096));
  if (color !== undefined) embed.setColor(color);
  if (footer) embed.setFooter({ text: footer.slice(0, 2048), ...(footerIconUrl ? { iconURL: footerIconUrl } : {}) });
  if (author) embed.setAuthor({ name: author.slice(0, 256), ...(authorIconUrl ? { iconURL: authorIconUrl } : {}) });
  if (image) embed.setImage(image);
  if (thumbnail) embed.setThumbnail(thumbnail);
  if (value.timestamp) embed.setTimestamp();
  if (Array.isArray(value.fields)) {
    const fields = value.fields
      .slice(0, 25)
      .map((field) => ({
        name: renderTemplate(String(field.name ?? "Campo"), variables).slice(0, 256),
        value: renderTemplate(String(field.value ?? "—"), variables).slice(0, 1024),
        inline: Boolean(field.inline)
      }));
    if (fields.length > 0) embed.addFields(fields);
  }
  return embed;
}

export function buildMessagePayload(message: StoredMessage, variables: MessageVariables): {
  content?: string;
  embeds?: APIEmbed[];
} {
  const content = renderOptional(message.content, variables);
  if (message.type === "text") {
    return { content: (content ?? "").slice(0, 2000) || " " };
  }
  return {
    ...(content ? { content: content.slice(0, 2000) } : {}),
    embeds: [buildEmbed(message.embed, variables).toJSON()]
  };
}
