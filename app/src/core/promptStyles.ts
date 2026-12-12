// How each kind of image model wants its prompt written (docs/ai.md, Prompt styles): plain sentences for models
// trained on captions, booru tags for anime models trained on tagged pictures, and the words that lift quality.
// Told to members under the prompt, to the prompt writer and to agents.

export interface PromptStyle {
  id: string;
  label: string;
  // One or two sentences for members.
  how: string;
  // Booru tags rather than sentences.
  tags: boolean;
  // Words most prompts for it start with, and a negative prompt that suits it ("" when it ignores negatives).
  positive: string;
  negative: string;
  // Whether the negative prompt does anything (models distilled to run at CFG 1 ignore it).
  negatives: boolean;
}

const tagNegative = "worst quality, low quality, lowres, bad anatomy, bad hands, extra digits, fewer digits, jpeg artifacts, signature, watermark, username, text";
const sentences = (id: string, label: string, how: string, negatives = false): PromptStyle =>
  ({ id, label, how, tags: false, positive: "", negative: negatives ? "blurry, low quality, distorted, watermark, text" : "", negatives });

const styles = {
  pony: {
    id: "pony", label: "Pony (tags)", tags: true, negatives: true,
    how: "Booru tags separated by commas, after Pony's score tags. source_anime, source_cartoon or source_realistic picks a look; rating_safe keeps it clean.",
    positive: "score_9, score_8_up, score_7_up", negative: "score_4, score_5, score_6, " + tagNegative,
  },
  illustrious: {
    id: "illustrious", label: "Illustrious and NoobAI (tags)", tags: true, negatives: true,
    how: "Booru tags separated by commas: the character count (1girl, solo), who, what they wear and do, then the place. Artist and character names from Danbooru work.",
    positive: "masterpiece, best quality, amazing quality, very aesthetic, absurdres", negative: tagNegative,
  },
  animeSd1: {
    id: "anime-sd1", label: "Anime SD 1.5 (tags)", tags: true, negatives: true,
    how: "Booru tags separated by commas. (word:1.2) makes a tag stronger, (word:0.8) weaker.",
    positive: "masterpiece, best quality", negative: tagNegative,
  },
  sd1: {
    id: "sd1", label: "SD 1.5 (phrases)", tags: false, negatives: true,
    how: "Short phrases separated by commas: the subject first, then style, lighting and camera. (word:1.2) makes a word stronger. The negative prompt matters a lot.",
    positive: "best quality, highly detailed", negative: "lowres, blurry, worst quality, low quality, bad anatomy, bad hands, deformed, watermark, text",
  },
  sdxl: {
    id: "sdxl", label: "SDXL (sentences or phrases)", tags: false, negatives: true,
    how: "A sentence or short phrases: the subject first, then the style, lighting and camera. Plain words work better than long lists of quality words.",
    positive: "high quality, detailed", negative: "lowres, blurry, worst quality, low quality, deformed, watermark, text",
  },
  sd35: sentences("sd35", "SD 3.5 (sentences)", "Describe the picture in full sentences, with any text to show in quotes. The negative prompt works but needs little.", true),
  flux: sentences("flux", "FLUX (sentences)", "Describe the picture in full sentences, as a caption would: subject, setting, style, light. Text in quotes is drawn as written. Quality words do little."),
  chroma: sentences("chroma", "Chroma (sentences)", "Describe the picture in full sentences. Unlike FLUX it takes a negative prompt.", true),
  zImageTurbo: sentences("z-image-turbo", "Z-Image Turbo (sentences)", "Describe the picture in detailed sentences, in English or Chinese. Text in quotes is drawn as written."),
  zImage: sentences("z-image", "Z-Image (sentences)", "Describe the picture in detailed sentences, in English or Chinese. Text in quotes is drawn as written.", true),
  qwen: sentences("qwen", "Qwen-Image (sentences)", "Describe the picture in detailed sentences. It draws text in quotes well, also long text and Chinese.", true),
  qwenEdit: sentences("qwen-edit", "Qwen Edit (instructions)", "Say the change to the picture as an instruction: \"make the jacket red\", \"remove the man on the left\", \"turn this into a watercolor\". Text in quotes is written as given."),
  minimax: sentences("minimax", "MiniMax (sentences)", "Describe the picture in detailed sentences."),
} satisfies Record<string, PromptStyle>;

const animeName = /anime|anything|waifu|hentai|manga|cartoon|toon|counterfeit|meina|abyss|pastel/i;

// The style for a checkpoint: by its base model first (Pony, Illustrious and NoobAI are SDXL but want tags), then
// its family, and for SD 1.5 by its name (anime merges want tags).
export function promptStyleOf(family: string | null, baseModel = "", name = ""): PromptStyle {
  if (/pony/i.test(baseModel)) return styles.pony;
  if (/illustrious|noob/i.test(baseModel) || /illustrious|noob/i.test(name)) return styles.illustrious;
  switch (family) {
    case "sd1":
    case "sd2":
      return animeName.test(name) ? styles.animeSd1 : styles.sd1;
    case "sdxl": return animeName.test(name) ? styles.illustrious : styles.sdxl;
    case "sd35-large":
    case "sd35-medium": return styles.sd35;
    case "flux1":
    case "flux2-klein-4b":
    case "flux2-klein-9b": return styles.flux;
    case "chroma": return styles.chroma;
    case "z-image": return styles.zImage;
    case "z-image-turbo": return styles.zImageTurbo;
    case "qwen-image":
    case "qwen-image-21": return styles.qwen;
    case "qwen-image-edit": return styles.qwenEdit;
    case "minimax-h3-image": return styles.minimax;
    default: return styles.sdxl;
  }
}

// The instructions for a language model that turns a member's description into prompts for this style.
export function promptWriterInstructions(style: PromptStyle, modelName: string): string {
  return [
    `You write prompts for the image model ${modelName}. Its prompt style: ${style.label}. ${style.how}`,
    style.tags
      ? "Write the positive prompt as booru tags separated by commas, lower case with spaces (not underscores), most important first."
      : "Write the positive prompt as clear English, the way the model's training captions describe pictures.",
    style.positive ? `Start the positive prompt with: ${style.positive}.` : "",
    style.negatives
      ? `Write a negative prompt of what to avoid${style.negative ? `, starting from: ${style.negative}` : ""}, adding things to avoid for this picture.`
      : "This model ignores negative prompts: leave the negative prompt empty.",
    "Keep what the member asked for, add the details a good picture needs (composition, setting, light, style) without changing their idea, and don't explain.",
  ].filter(Boolean).join("\n");
}
