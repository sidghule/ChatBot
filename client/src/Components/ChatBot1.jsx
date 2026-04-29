
import { useEffect, useRef, useState, useCallback } from "react";
import { socket } from "./Socket";
import "../index.css";

export default function App() {
  
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [messages, setMessages] = useState([]);
  const [isConnected, setIsConnected] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [inputEnabled, setInputEnabled] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [audioProcessing, setAudioProcessing] = useState(false);

  const gptModeRef = useRef(false);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);
 
  useEffect(() => {
    if (inputEnabled) inputRef.current?.focus();
  }, [inputEnabled]);

  const pushMessage = useCallback((sender, text, type = "text") => {
    setMessages((prev) => [...prev, { sender, text, type, id: Date.now() + Math.random() }]);
  }, []);

  useEffect(() => {
    socket.on("connect", () => setIsConnected(true));
    socket.on("disconnect", () => { setIsConnected(false); setInputEnabled(false); });

    socket.on("question", ({ text }) => {
      pushMessage("bot", text);
      setInputEnabled(true);
      setIsSubmitting(false);
      setError("");
    });

    socket.on("validationError", ({ message }) => {
      setError(message);
      setIsSubmitting(false);
      setInputEnabled(true);
    });

    socket.on("calculating", ({ message }) => {
      pushMessage("bot", message);
      setInputEnabled(false);
    });

    socket.on("calculationResult", ({ name, source, destination, weight, distance, amount }) => {
      pushMessage(
        "bot",
        {
          fields: [
            { icon: "👤", label: "Name", value: name },
            { icon: "📍", label: "Source", value: source },
            { icon: "📍", label: "Destination", value: destination },
            { icon: "⚖️", label: "Weight", value: `${weight} kg` },
            { icon: "📏", label: "Distance", value: `${distance} km` },
            { icon: "💰", label: "Amount", value: amount },
          ]
        },
        "summary"
      );
      gptModeRef.current = true;
      setIsSubmitting(false);
      setInputEnabled(true);
    });

    socket.on("calculationError", ({ message }) => {
      pushMessage("bot", `❌ ${message}`);
      setIsSubmitting(false);
      setInputEnabled(true);
    });

    socket.on("chatgptAnswer", (reply) => {
      pushMessage("bot", reply);
      setIsSubmitting(false);
      setInputEnabled(true);
    });

    socket.on("chatgptError", ({ message }) => {
      pushMessage("bot", `⚠️ ${message}`);
      setIsSubmitting(false);
      setInputEnabled(true);
    });

    socket.on("audioAnswerExtracted", ({ extractedValue }) => {
      setAudioProcessing(false);
      pushMessage("user", extractedValue);
      setIsSubmitting(true);
      setInputEnabled(false);
      setError("");
      console.log("ChatGptMode inside the audioAnswerExtracted", gptModeRef.current);
      if (gptModeRef.current) {
        console.log("We Are Inside of if block of audioAnswerExtracted");
        socket.emit("chatgptQuestion", { question: extractedValue });
      } else {
        socket.emit("submitAnswer", { answer: extractedValue });
      }
    });

    socket.on("audioError", ({ message }) => {
      setAudioProcessing(false);
      setError(message);
      setInputEnabled(true);
    });

    socket.on("welcome", ({ message }) => pushMessage("bot", message));

    return () => {
      socket.off("connect");
      socket.off("disconnect");
      socket.off("question");
      socket.off("validationError");
      socket.off("calculating");
      socket.off("calculationResult");
      socket.off("calculationError");
      socket.off("chatgptAnswer");
      socket.off("chatgptError");
      socket.off("audioAnswerExtracted");
      socket.off("audioError");
      socket.off("welcome");
    };
  }, [pushMessage]);

  const handleSubmit = useCallback((e) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isSubmitting || !inputEnabled) return;

    pushMessage("user", trimmed);
    setInput("");
    setError("");
    setIsSubmitting(true);
    setInputEnabled(false);

    if (gptModeRef.current) {
      socket.emit("chatgptQuestion", { question: trimmed });
    } else {
      socket.emit("submitAnswer", { answer: trimmed });
    }
  }, [input, isSubmitting, inputEnabled, pushMessage]);

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const startRecording = async () => {
    if (!inputEnabled || isRecording || audioProcessing) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunksRef.current = [];
      const mediaRecorder = new MediaRecorder(stream, { mimeType: "audio/webm" });
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      mediaRecorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const audioBlob = new Blob(audioChunksRef.current, { type: "audio/webm" });
        const reader = new FileReader();

        reader.onloadend = () => {
          const base64Audio = reader.result.split(",")[1];
          setAudioProcessing(true);
          setInputEnabled(false);
          socket.emit("audioAnswer", { audio: base64Audio, mimeType: "audio/webm" });
        };

        reader.readAsDataURL(audioBlob);
      };

      mediaRecorder.start();
      setIsRecording(true);
    } catch {
      setError("Microphone access denied.");
    }
  };

  const toggleRecording = () => {
    if (isRecording) {
      mediaRecorderRef.current?.stop();
      setIsRecording(false);
    } else {
      startRecording();
    }
  };

  const handleReset = () => {
    gptModeRef.current = false;
    setInputEnabled(false);
    socket.emit("resetSession");
  };

  return (
    <div style={s.page}>
      <div style={s.chatBox}>

        <div style={s.header}>
          <div style={s.headerLeft}>
            <div style={s.avatarWrap}>
              <span style={{ fontSize: 22 }}>📦</span>
            </div>
            <div>
              <div style={s.headerTitle}>Parcel Assistant</div>
              <div style={s.headerSub}>Fast &amp; Reliable Shipping</div>
            </div>
          </div>
          <div style={s.statusBadge}>
            <div style={{ ...s.dot, background: isConnected ? "#4ade80" : "#f87171" }} />
            <span style={{ fontSize: 11, color: isConnected ? "#4ade80" : "#f87171", fontWeight: 600 }}>
              {isConnected ? "Online" : "Offline"}
            </span>
          </div>
        </div>

        <div style={s.messages}>
          {messages.map((msg) => (
            <div
              key={msg.id}
              style={{
                display: "flex",
                justifyContent: msg.sender === "bot" ? "flex-start" : "flex-end",
                marginBottom: 10,
              }}
            >
              <div style={{
                ...s.bubble,
                ...(msg.sender === "bot" ? s.bubbleBot : s.bubbleUser),
                ...(msg.type === "summary" ? s.bubbleSummary : {}),
              }}>
                {msg.type === "summary" ? (
                  <>
                    <p style={{ fontWeight: "bold", marginBottom: "10px", fontSize: 14 }}>🧾 Parcel Summary:</p>
                    {msg.text.fields.map((field, i) => (
                      <div key={i} style={{ display: "flex", gap: "8px", marginBottom: "8px", alignItems: "flex-start" }}>
                        <span>{field.icon}</span>
                        <span>
                          <strong>{field.label}:</strong>{" "}
                          <span style={{ wordBreak: "break-word" }}>{field.value}</span>
                        </span>
                      </div>
                    ))}
                    <button onClick={handleReset} style={s.resetBtn}>
                      📦 Book Another Parcel
                    </button>
                  </>
                ) : (
                  <span style={{ whiteSpace: "pre-line" }}>{msg.text}</span>
                )}
              </div>
            </div>
          ))}
          <div ref={messagesEndRef} />
        </div>

        {error && (
          <div style={s.errorBar}>⚠️ {error}</div>
        )}

        <div style={s.inputWrapper}>
          <input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              audioProcessing ? "Processing voice..." :
              isRecording ? "Recording... tap mic to stop" :
              gptModeRef.current ? "Ask me anything about your parcel..." :
              "Type your answer..."
            }
            disabled={!inputEnabled || isRecording || audioProcessing}
            style={s.inputField}
            maxLength={300}
          />

          <button
            onClick={toggleRecording}
            disabled={!inputEnabled || audioProcessing}
            style={{
              ...s.micBtn,
              background: "linear-gradient(135deg, #a78bfa, #7c3aed)",
              boxShadow: isRecording
                ? "0 4px 14px rgba(239,68,68,0.4)"
                : "0 4px 14px rgba(124,58,237,0.3)",
              opacity: (!inputEnabled || audioProcessing) ? 0.45 : 1,
            }}
            title={isRecording ? "Stop recording" : "Voice input"}
          >
            {isRecording ? "⏹️" : "🎙️"}
          </button>

          <button
            onClick={(e) => handleSubmit(e)}
            disabled={!inputEnabled || !input.trim() || isRecording || audioProcessing}
            style={{
              ...s.sendBtn,
              opacity: (!inputEnabled || !input.trim() || isRecording || audioProcessing) ? 0.45 : 1,
            }}
          >
            Send
          </button>
        </div>
      </div>

      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&display=swap');

        @keyframes blink {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.3; transform: scale(0.7); }
        }
        @keyframes fadeSlideIn {
          from { opacity: 0; transform: translateY(8px); }
          to { opacity: 1; transform: translateY(0); }
        }
        input:focus { outline: none; }
        button { cursor: pointer; }
        button:disabled { cursor: not-allowed; }
        button:hover:not(:disabled) { filter: brightness(1.08); }
        ::-webkit-scrollbar { width: 4px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: rgba(124,58,237,0.2); border-radius: 4px; }
      `}</style>
    </div>
  );
}

const s = {
  page: {
    minHeight: "100vh",
    width: "100vw",
    display: "flex",
    justifyContent: "center",
    alignItems: "center",
    background: "#f0f0f5",
    fontFamily: "'DM Sans', sans-serif",
  },
  chatBox: {
    width: 520,
    maxWidth: "95vw",
    height: 680,
    maxHeight: "95vh",
    display: "flex",
    flexDirection: "column",
    background: "#ffffff",
    borderRadius: 24,
    overflow: "hidden",
    boxShadow: "0 20px 60px rgba(0,0,0,0.12), 0 4px 16px rgba(124,58,237,0.08)",
  },
  header: {
    background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
    padding: "30px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "15px",
    borderRadius: "12px 12px 0 0",
    boxShadow: "0 2px 10px rgba(0,0,0,0.1)",
  },
  headerLeft: {
    display: "flex",
    alignItems: "center",
    gap: 13,
  },
  avatarWrap: {
    width: 44,
    height: 44,
    borderRadius: "50%",
    background: "rgba(255,255,255,0.2)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backdropFilter: "blur(8px)",
    border: "1.5px solid rgba(255,255,255,0.3)",
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: 700,
    color: "#ffffff",
    letterSpacing: "-0.2px",
  },
  headerSub: {
    fontSize: 11,
    color: "rgba(255,255,255,0.65)",
    marginTop: 2,
    fontWeight: 500,
  },
  statusBadge: {
    display: "flex",
    alignItems: "center",
    gap: 5,
    background: "rgba(255,255,255,0.12)",
    borderRadius: 20,
    padding: "5px 10px",
    backdropFilter: "blur(8px)",
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: "50%",
    flexShrink: 0,
  },
  messages: {
    flex: 1,
    overflowY: "auto",
    padding: "20px 18px",
    display: "flex",
    flexDirection: "column",
    background: "#ffffff",
  },
  botAvatar: {
    width: 28,
    height: 28,
    borderRadius: "50%",
    background: "linear-gradient(135deg, #ede9fe, #ddd6fe)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: 13,
    flexShrink: 0,
    marginRight: 8,
    alignSelf: "flex-end",
    marginBottom: 2,
  },
  bubble: {
    maxWidth: "68%",
    padding: "11px 16px",
    borderRadius: 20,
    fontSize: 14,
    lineHeight: 1.6,
    wordBreak: "break-word",
    animation: "fadeSlideIn 0.25s ease",
  },
  bubbleBot: {
    background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
    color: "#ffffff",
    borderBottomLeftRadius: 5,
    boxShadow: "0 4px 15px rgba(102, 126, 234, 0.4)",
    fontWeight: 500,
  },
  bubbleUser: {
    // background: "linear-gradient(135deg, #f093fb 0%, #f5576c 100%)",
    background: "#8494FF",
    color: "#ffffff",
    borderBottomRightRadius: 5,
    boxShadow: "0 4px 15px rgba(110, 89, 203, 0.29)",
    border: "1px solid #e8e4f3",
    fontWeight: 400,
  },
  bubbleSummary: {
    background: "linear-gradient(135deg, #5b21b6, #6d28d9)",
    border: "none",
    borderLeft: "3px solid #c4b5fd",
    fontSize: 13,
    lineHeight: 1.9,
    maxWidth: "80%",
  },
  errorBar: {
    margin: "0 18px 10px",
    padding: "9px 14px",
    background: "#fef2f2",
    border: "1px solid #fecaca",
    borderRadius: 10,
    fontSize: 13,
    color: "#dc2626",
    flexShrink: 0,
    fontWeight: 500,
  },
  inputWrapper: {
    padding: "12px 16px 16px",
    background: "#ffffff",
    borderTop: "1px solid #ede9fe",
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: 10,
  },
  inputRow: {
    display: "contents",
  },
  inputField: {
    flex: 1,
    padding: "13px 18px",
    fontSize: 14,
    border: "1.5px solid #e8e4f3",
    borderRadius: 50,
    background: "#f8f7fc",
    color: "#1a1a2e",
    fontFamily: "'DM Sans', sans-serif",
    fontWeight: 400,
    transition: "border-color 0.2s, box-shadow 0.2s",
  },
  micBtn: {
    width: 46,
    height: 46,
    borderRadius: "50%",
    border: "none",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    transition: "all 0.2s",
  },
  sendBtn: {
    height: 46,
    padding: "0 24px",
    borderRadius: 50,
    background: "linear-gradient(135deg, #6d28d9, #7c3aed)",
    border: "none",
    color: "#ffffff",
    fontSize: 14,
    fontWeight: 700,
    fontFamily: "'DM Sans', sans-serif",
    flexShrink: 0,
    transition: "all 0.2s",
    boxShadow: "0 4px 14px rgba(109,40,217,0.3)",
    letterSpacing: "0.3px",
  },
  resetBtn: {
    marginTop: 10,
    padding: "10px 20px",
    borderRadius: 50,
    background: "linear-gradient(135deg, #6d28d9, #7c3aed)",
    border: "none",
    color: "#ffffff",
    fontSize: 13,
    fontWeight: 700,
    cursor: "pointer",
    boxShadow: "0 4px 14px rgba(109,40,217,0.3)",
    display: "block",
  },
};