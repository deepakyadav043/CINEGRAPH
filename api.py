from fastapi.staticfiles import StaticFiles

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from langchain_core.messages import ToolMessage

import main as chatbot

app = FastAPI(title="CineGraph API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class ChatRequest(BaseModel):
    message: str


@app.get("/")
def home():
    return {"message": "CineGraph API is running!"}


@app.post("/chat")
def chat_endpoint(req: ChatRequest):
    try:
        if not req.message.strip():
            raise HTTPException(
                status_code=400,
                detail="Message cannot be empty",
            )

        start = len(chatbot.message_history)
        reply = chatbot.chat(req.message)

        if isinstance(reply, list):
            reply = "".join(
                p.get("text", "") if isinstance(p, dict) else str(p)
                for p in reply
            )

        used_tools = [
            m.name
            for m in chatbot.message_history[start:]
            if isinstance(m, ToolMessage) and m.name
        ]

        return {
            "reply": reply,
            "tools": used_tools,
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/reset")
def reset_chat():
    chatbot.message_history.clear()
    return {
        "ok": True,
        "message": "Chat history cleared successfully",
    }

app.mount("/", StaticFiles(directory="static", html=True), name="static")