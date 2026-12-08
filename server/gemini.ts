import express from "express";
import type { Request, Response } from "express";
import { GoogleGenAI, Modality, ThinkingLevel, Type } from "@google/genai";

let cachedAi: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    const err = new Error(
      "GEMINI_API_KEY is not configured on the server. Please add it in Settings > Secrets."
    );
    (err as any).statusCode = 500;
    throw err;
  }

  if (!cachedAi || cachedApiKey !== apiKey) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
    cachedApiKey = apiKey;
  }

  return cachedAi;
}

function formatGeminiError(error: any, fallbackMessage: string): { status: number; message: string } {
  const statusFromError =
    typeof error?.statusCode === "number"
      ? error.statusCode
      : typeof error?.status === "number"
        ? error.status
        : 500;

  const rawMessage = typeof error?.message === "string" ? error.message : "";

  if (statusFromError === 403 || rawMessage.includes("PERMISSION_DENIED")) {
    return {
      status: 403,
      message: "Gemini API access was denied. Please verify your API key in Settings > Secrets.",
    };
  }
  if (statusFromError === 400 && rawMessage.includes("API_KEY_INVALID")) {
    return {
      status: 400,
      message: "The configured Gemini API key is invalid. Please check Settings > Secrets.",
    };
  }
  if (statusFromError === 429 || rawMessage.includes("RESOURCE_EXHAUSTED")) {
    return {
      status: 429,
      message: "Gemini API quota exceeded. Please try again later or upgrade your API key in Settings > Secrets.",
    };
  }
  if (statusFromError === 404 || rawMessage.includes("NOT_FOUND")) {
    return {
      status: 404,
      message: "The requested Gemini model is unavailable.",
    };
  }

  return {
    status: statusFromError >= 400 && statusFromError < 600 ? statusFromError : 500,
    message: rawMessage || fallbackMessage,
  };
}

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/avif",
]);

const VOICE_MAPPING: Record<string, string> = {
  Robot: "Fenrir",
  Girl: "Kore",
  Woman: "Zephyr",
  Man: "Puck",
  "Deep Man": "Charon",
  Kore: "Kore",
  Zephyr: "Zephyr",
  Puck: "Puck",
  Charon: "Charon",
};

interface SanitizedPart {
  text?: string;
  inlineData?: {
    data: string;
    mimeType: string;
  };
}

interface SanitizedTurn {
  role: "user" | "model";
  parts: SanitizedPart[];
}

function sanitizeChatContents(rawContents: unknown): SanitizedTurn[] | null {
  if (!Array.isArray(rawContents) || rawContents.length === 0 || rawContents.length > 30) {
    return null;
  }

  const sanitized: SanitizedTurn[] = [];
  for (const turn of rawContents) {
    if (!turn || typeof turn !== "object") return null;
    const role = (turn as any).role;
    const parts = (turn as any).parts;
    if ((role !== "user" && role !== "model") || !Array.isArray(parts) || parts.length === 0 || parts.length > 12) {
      return null;
    }

    const sanitizedParts: SanitizedPart[] = [];
    for (const part of parts) {
      if (!part || typeof part !== "object") return null;

      if (typeof (part as any).text === "string") {
        const text = (part as any).text;
        if (text.length > 25000) return null;
        sanitizedParts.push({ text });
      } else if ((part as any).inlineData && typeof (part as any).inlineData === "object") {
        const data = (part as any).inlineData.data;
        const mimeType = (part as any).inlineData.mimeType;
        if (
          typeof data !== "string" ||
          data.length === 0 ||
          data.length > 12 * 1024 * 1024 ||
          typeof mimeType !== "string" ||
          !ALLOWED_IMAGE_MIME_TYPES.has(mimeType)
        ) {
          return null;
        }
        sanitizedParts.push({
          inlineData: { data, mimeType },
        });
      } else {
        return null;
      }
    }

    sanitized.push({ role, parts: sanitizedParts });
  }

  return sanitized;
}

export const geminiRouter = express.Router();

// Chat endpoint (supports multimodal history + thinking level)
geminiRouter.post("/chat", async (req: Request, res: Response) => {
  try {
    const contents = sanitizeChatContents(req.body?.contents);
    if (!contents) {
      return res.status(400).json({ error: "Invalid chat conversation payload." });
    }

    const rawSystemInstruction = req.body?.systemInstruction;
    const systemInstruction =
      typeof rawSystemInstruction === "string" && rawSystemInstruction.trim().length > 0
        ? rawSystemInstruction.slice(0, 6000)
        : undefined;

    const ai = getGeminiClient();
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents,
      config: {
        ...(systemInstruction ? { systemInstruction } : {}),
        thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
      },
    });

    const finishReason = response.candidates?.[0]?.finishReason ?? null;
    const text =
      response.text ||
      (finishReason === "SAFETY"
        ? "I've hit a safety boundary. Let's try another topic!"
        : "Neural protocols processing... (Ready)");

    return res.json({ text, finishReason });
  } catch (error) {
    console.error("Gemini Chat Error:", error);
    const { status, message } = formatGeminiError(error, "Failed to generate AI response.");
    return res.status(status).json({ error: message });
  }
});

// Image generation endpoint
geminiRouter.post("/image", async (req: Request, res: Response) => {
  try {
    const rawPrompt = req.body?.prompt;
    if (typeof rawPrompt !== "string" || !rawPrompt.trim() || rawPrompt.length > 2000) {
      return res.status(400).json({ error: "A valid prompt (1-2000 characters) is required." });
    }

    const prompt = rawPrompt.trim();
    const ai = getGeminiClient();
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash-image",
      contents: {
        parts: [
          {
            text: `A vibrant, futuristic digital masterpiece with cinematic lighting. Subject: ${prompt}. Professional quality, high resolution.`,
          },
        ],
      },
      config: {
        imageConfig: {
          aspectRatio: "1:1",
        },
      },
    });

    let imageUrl: string | null = null;
    for (const part of response.candidates?.[0]?.content?.parts || []) {
      if (part.inlineData?.data) {
        const mimeType = part.inlineData.mimeType || "image/png";
        imageUrl = `data:${mimeType};base64,${part.inlineData.data}`;
        break;
      }
    }

    return res.json({ imageUrl });
  } catch (error) {
    console.error("Gemini Image Gen Error:", error);
    const { status, message } = formatGeminiError(error, "Failed to generate image.");
    return res.status(status).json({ error: message });
  }
});

// Text-to-Speech endpoint
geminiRouter.post("/tts", async (req: Request, res: Response) => {
  try {
    const rawText = req.body?.text;
    if (typeof rawText !== "string" || !rawText.trim() || rawText.length > 5000) {
      return res.status(400).json({ error: "Valid text (1-5000 characters) is required." });
    }

    const selectedVoice =
      typeof req.body?.selectedVoice === "string" ? req.body.selectedVoice : "Kore";
    const voiceName = VOICE_MAPPING[selectedVoice] || "Kore";
    const text = rawText.trim();

    const ttsPrompt =
      voiceName === "Fenrir"
        ? `Say this in a monotone, futuristic robotic voice: ${text}`
        : `Say this naturally and with clarity: ${text}`;

    const ai = getGeminiClient();
    const response = await ai.models.generateContent({
      model: "gemini-3.1-flash-tts-preview",
      contents: [{ parts: [{ text: ttsPrompt }] }],
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: voiceName as any },
          },
        },
      },
    });

    const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    const audioBase64 = inlineData?.data || null;
    const mimeType = inlineData?.mimeType || "audio/pcm";

    return res.json({ audioBase64, mimeType });
  } catch (error) {
    console.error("Gemini TTS Error:", error);
    const { status, message } = formatGeminiError(error, "Failed to synthesize speech.");
    return res.status(status).json({ error: message });
  }
});

// Storyboard generation endpoint
geminiRouter.post("/storyboard", async (req: Request, res: Response) => {
  try {
    const rawPrompt = req.body?.prompt;
    if (typeof rawPrompt !== "string" || !rawPrompt.trim() || rawPrompt.length > 2000) {
      return res.status(400).json({ error: "A valid prompt (1-2000 characters) is required." });
    }

    const prompt = rawPrompt.trim();
    const ai = getGeminiClient();
    const result = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: `Create a cinematic 4-frame video storyboard description for: "${prompt}".`,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              frame: {
                type: Type.STRING,
                description: "The scene title, e.g., Scene 1: Close Up",
              },
              desc: {
                type: Type.STRING,
                description: "A vivid cinematic description of what happens in this frame.",
              },
            },
          },
        },
      },
    });

    const dataText = (result.text || "").trim();
    let storyboard: { frame: string; desc: string }[] | null = null;

    try {
      const parsed = JSON.parse(dataText);
      if (Array.isArray(parsed)) {
        storyboard = parsed
          .filter(
            (item) =>
              item &&
              typeof item === "object" &&
              typeof item.frame === "string" &&
              typeof item.desc === "string"
          )
          .slice(0, 8);
      }
    } catch {
      const jsonMatch = dataText.match(/\[.*\]/s);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (Array.isArray(parsed)) {
          storyboard = parsed
            .filter(
              (item) =>
                item &&
                typeof item === "object" &&
                typeof item.frame === "string" &&
                typeof item.desc === "string"
            )
            .slice(0, 8);
        }
      }
    }

    if (!storyboard || storyboard.length === 0) {
      return res.json({
        storyboard: [
          {
            frame: "Synthesis Error",
            desc: "The neural network returned non-standard data. Please try another seed.",
          },
        ],
      });
    }

    return res.json({ storyboard });
  } catch (error) {
    console.error("Gemini Storyboard Error:", error);
    const { status, message } = formatGeminiError(error, "Failed to generate storyboard.");
    return res.status(status).json({ error: message });
  }
});
