
import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import Groq from "groq-sdk";
import dotenv from "dotenv";
import admin from "firebase-admin";
import { getCoordinates } from "./Location.js";
import { getRoadDistanceKm } from "./Distance.js";
import { calculatePrice } from "./Price.js";
import { Buffer } from "buffer";
import fs from "fs";
import path from "path";
import os from "os";

dotenv.config();

const app = express();
const server = createServer(app);

app.use(express.json());
app.get("/", (_req, res) => res.send("Server running"));

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });


admin.initializeApp({
  credential: admin.credential.cert({
    projectId: process.env.FIREBASE_PROJECT_ID,
    privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
  }),
  databaseURL: process.env.FIREBASE_DATABASE_URL,
});
const db = admin.database();

const io = new Server(server, {
  cors: {
    origin: process.env.FRONTEND_URL,
    methods: ["GET", "POST"],
    credentials: true,
  },
  maxHttpBufferSize: 5 * 1024 * 1024,
});

const QUESTIONS = [
  {
    id: "name",
    text: "👤 What is your full name?",
    validate: (v) => typeof v === "string" && v.trim().length >= 3,
    error: "Name must be at least 3 characters.",
    extract: "Extract only the person's full name. Example: 'My name is John Doe' → 'John Doe'",
  },
  {
    id: "email",
    text: "📧 What is your email address?",
    validate: (v) => typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()),
    error: "Please enter a valid email address.",
    extract: "Extract only the email address from the text.",
  },
  {
    id: "source",
    text: "📍 What is the Origin location of the parcel?",
    validate: (v) => typeof v === "string" && v.trim().length > 2,
    error: "Please enter a valid source location.",
    extract: "Extract only the place/city name as the source location.",
  },
  {
    id: "destination",
    text: "📍 What is the destination location of the parcel?",
    validate: (v) => typeof v === "string" && v.trim().length > 2,
    error: "Please enter a valid destination location.",
    extract: "Extract only the place/city name as the destination location.",
  },
  {
    id: "weight",
    text: "⚖️ What is the weight of the parcel in kg?",
    validate: (v) => {
      const n = Number(v);
      return !isNaN(n) && n > 0 && n <= 1000;
    },
    error: "Please enter a valid weight between 0 and 1000 kg.",
    extract: "Extract only the numeric weight value in kg. Example: 'it weighs about 5 kilograms' → '5'",
  },
];


const sessions = new Map();

function createSession(socketId) {
  return {
    socketId,
    step: 0,
    answers: {},
    parcel: null,
    conversationId: `conv_${socketId}_${Date.now()}`,
    lastSubmitTime: 0,
    submitCount: 0,
  };
}

async function saveMessage(conversationId, text, senderType) {
  try {
    const ref = db.ref(`messages/${conversationId}`).push();
    await ref.set({
      text: String(text).slice(0, 2000),
      senderType,
      createdAt: Date.now(),
    });
  } catch (err) {
    console.error("[Firebase] saveMessage failed:", err.message);
  }
}


function isRateLimited(session) {
  const now = Date.now();
  if (now - session.lastSubmitTime > 10_000) {
    session.submitCount = 0;
  }
  session.lastSubmitTime = now;
  session.submitCount += 1;
  return session.submitCount > 10;
}


function sanitize(value) {
  if (typeof value !== "string") return "";
  return value
    .trim()
    .slice(0, 500)
    .replace(/[<>]/g, "");
}


async function processAudio(base64Audio, mimeType, currentQuestion) {
  const ext = mimeType.includes("webm") ? "webm" : "mp4";
  const tmpPath = path.join(os.tmpdir(), `audio_${Date.now()}.${ext}`);

  try {
    const buffer = Buffer.from(base64Audio, "base64");
    fs.writeFileSync(tmpPath, buffer);

    const transcription = await groq.audio.transcriptions.create({
      file: fs.createReadStream(tmpPath),
      model: "whisper-large-v3",
      language: "en",
    });

    const rawTranscript = transcription.text?.trim();
    if (!rawTranscript) throw new Error("Could not understand audio. Please speak clearly.");

    console.log(`[Audio] Raw transcript: "${rawTranscript}"`);

    const extraction = await groq.chat.completions.create({
      model: "llama-3.3-70b-versatile",
      temperature: 0,
      max_tokens: 60,
      messages: [
        {
          role: "system",
          content: `You are a data extraction assistant. Extract ONLY the specific value asked for. 
            Return ONLY the extracted value with no explanation, no punctuation, no extra words.
            If you cannot extract a clear value, return: UNCLEAR
            in case of Source address and Destination Addess i need full valid address 
            Ex: 1 Dr Carlton B Goodlett Pl San Francisco, CA 94102 USA,
                Golden Gate Bridge San Francisco, CA 94129 USA`,
        },
        {
          role: "user",
          content: `Question asked: "${currentQuestion.text}"
            Extraction rule: ${currentQuestion.extract}
            Raw speech transcript: "${rawTranscript}"

            Return ONLY the extracted value:`,
        },
      ],
    });

    const extracted = extraction.choices[0]?.message?.content?.trim();

    if (!extracted || extracted === "UNCLEAR") {
      throw new Error(`Could not extract a clear answer from your audio. Please try again or type your answer.`);
    }

    console.log(`[Audio] Extracted value: "${extracted}"`);
    return extracted;

  } finally {
    try { fs.unlinkSync(tmpPath); } catch (_) {}
  }
}


io.on("connection", (socket) => {
  console.log(`[Socket] Connected: ${socket.id}`);

  const session = createSession(socket.id);
  sessions.set(socket.id, session);

  saveMessage(session.conversationId, "👋 Hi! I'll help you calculate your parcel journey.", "bot");

  socket.emit("welcome", { message: "👋 Hi! I'll help you calculate your parcel journey." });

  setTimeout(() => {
    const firstQ = QUESTIONS[0];
    socket.emit("question", { text: firstQ.text, step: 0, total: QUESTIONS.length });
    saveMessage(session.conversationId, firstQ.text, "bot");
  }, 800);

  socket.on("resetSession", () => {
    const session = sessions.get(socket.id);
    if (!session) return;
    session.step = 0;
    session.answers = {};
    session.parcel = null;

    const firstQ = QUESTIONS[0];
    socket.emit("question", { text: firstQ.text, step: 0, total: QUESTIONS.length });
    saveMessage(session.conversationId, firstQ.text, "bot");
  });


  socket.on("submitAnswer", async ({ answer }) => {
    try {
      const session = sessions.get(socket.id);
      console.log("step before:", session.step);
      console.log("validated:", QUESTIONS[session.step].validate(answer));
      if (!session) return;

      if (isRateLimited(session)) {
        socket.emit("validationError", { message: "Slow down! Too many requests." });
        return;
      }

      if (session.step >= QUESTIONS.length) return;

      const sanitized = sanitize(answer);
      if (!sanitized) {
        socket.emit("validationError", { message: "Answer cannot be empty." });
        return;
      }

      const currentQuestion = QUESTIONS[session.step];

      if (!currentQuestion.validate(sanitized)) {
        socket.emit("validationError", { message: currentQuestion.error });
        return;
      }

      session.answers[currentQuestion.id] = sanitized;
      session.step += 1;
      console.log("step after:", session.step);
      console.log("emitting question:", QUESTIONS[session.step]?.text);

      if (session.step >= QUESTIONS.length) {
        const calcMsg = "Thank you! 📦 Calculating your parcel journey...";
        socket.emit("calculating", { message: calcMsg });
        await handleCalculation(socket, session);
        return;
      }

      const nextQ = QUESTIONS[session.step];
      socket.emit("question", {
        text: nextQ.text,
        step: session.step,
        total: QUESTIONS.length,
      });

    }catch (err) {
      console.error("[submitAnswer] Error:", err.message);
      socket.emit("validationError", { message: "Something went wrong. Please try again." });
    }
  });

  socket.on("audioAnswer", async ({ audio, mimeType }) => {
    try {
      const session = sessions.get(socket.id);
      if (!session) return;

      if (!audio || typeof audio !== "string" || audio.length > 4_000_000) {
        socket.emit("audioError", { message: "Invalid or too large audio. Max 3MB." });
        return;
      }

      
      const isGptMode = session.step >= QUESTIONS.length && session.parcel !== null;

      if (isGptMode) {
        const ext = mimeType.includes("webm") ? "webm" : "mp4";
        const tmpPath = path.join(os.tmpdir(), `audio_${Date.now()}.${ext}`);

        try {
          const buffer = Buffer.from(audio, "base64");
          fs.writeFileSync(tmpPath, buffer);

          const transcription = await groq.audio.transcriptions.create({
            file: fs.createReadStream(tmpPath),
            model: "whisper-large-v3",
            language: "en",
          });

          const rawTranscript = transcription.text?.trim();
          if (!rawTranscript) throw new Error("Could not understand audio. Please speak clearly.");

          console.log(`[Audio GPT Mode] Transcript: "${rawTranscript}"`);
          socket.emit("audioAnswerExtracted", { extractedValue: rawTranscript });

        }finally {
          try { fs.unlinkSync(tmpPath); } catch (_) {}
        }

        return;
      }


      const currentQuestion = QUESTIONS[session.step];
      const extractedValue = await processAudio(audio, mimeType || "audio/webm", currentQuestion);
      socket.emit("audioAnswerExtracted", { extractedValue });

    } catch (err) {
      console.error("[audioAnswer] Error:", err.message);
      socket.emit("audioError", { message: err.message || "Audio processing failed. Please type your answer." });
    }
  });


  socket.on("chatgptQuestion", async ({ question }) => {
    console.log("Groq is answering");
    try {
      const session = sessions.get(socket.id);
      if (!session) return;

      if (!session.parcel) {
        socket.emit("chatgptError", { message: "No parcel data available yet." });
        return;
      }

      const sanitizedQ = sanitize(question);
      if (!sanitizedQ || sanitizedQ.length < 2) {
        socket.emit("chatgptError", { message: "Question is too short." });
        return;
      }

      const completion = await groq.chat.completions.create({
        model: "llama-3.3-70b-versatile",
        temperature: 0.3,
        max_tokens: 100,
        messages: [
          {
            role: "system",
            content: `You are a parcel delivery assistant.
              You can explain pricing, delivery logic, and give general estimates.
              If the user asks about other platforms, do NOT refuse.
              Instead, explain that prices vary and give a general comparison or guidance,
              while clearly stating that the shown price is for our service.
              Be helpful and business-friendly.
              Make sure your response is short and useful for the client.
              All prices should be in USD ($) format.
              If the user asks something completely unrelated to parcel or delivery,
              politely decline and redirect them to parcel-related topics.`,
          },
          {
            role: "user",
            content: `Parcel Details:
            - Source: ${session.parcel.source}
            - Destination: ${session.parcel.destination}
            - Distance: ${session.parcel.distance} km
            - Weight: ${session.parcel.weight} kg
            - Our Price: ₹${session.parcel.amount}

            User question: ${sanitizedQ}`,
          },
        ],
      });

      const reply = completion.choices[0]?.message?.content?.trim();
      if (!reply) throw new Error("Empty response from AI");

      socket.emit("chatgptAnswer", reply);
      await saveMessage(session.conversationId, reply, "bot");

    } catch (err) {
      console.error("[chatgptQuestion] Error:", err.message);
      socket.emit("chatgptError", { message: "Chat service unavailable. Please try again." });
    }
  });


  socket.on("disconnect", () => {
    console.log(`[Socket] Disconnected: ${socket.id}`);
    sessions.delete(socket.id);
  });
});


async function handleCalculation(socket, session) {
  try {
    const { name, source, destination, weight } = session.answers;

    const src = await getCoordinates(source);
    const dest = await getCoordinates(destination);
    console.log("Src is:",src,"Dest Is:",dest);
    console.log("Now We are calculating Distance");
    const distanceKm = await getRoadDistanceKm(src, dest);
    
    const amount = calculatePrice(distanceKm, Number(weight));
    
    console.log(amount);

    const parcel = {
      name,
      source,
      destination,
      weight,
      distance: distanceKm.toFixed(2),
      amount,
    };

    session.parcel = parcel;

    socket.emit("calculationResult", parcel);

  } catch (err) {
    console.error("[Calculation] Error:", err.message);
    socket.emit("calculationError", { message: "Could not calculate route. Please check your locations and try again." });
  }
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Backend Running on http://localhost:${PORT}`);
});