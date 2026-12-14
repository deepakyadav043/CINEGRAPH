
import json
import logging
import sqlite3

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from langchain_core.messages import (
    ToolMessage,
    messages_to_dict,
    messages_from_dict,
)

import main as chatbot


# --------------------------------------------------
# CONFIGURATION
# --------------------------------------------------

app = FastAPI(title="CineGraph API")

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("cinegraph")

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "cinegraph_memory.db"


# --------------------------------------------------
# CORS
# --------------------------------------------------

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Restrict to frontend domain in production
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


# --------------------------------------------------
# DATABASE INITIALIZATION
# --------------------------------------------------

def init_db():

    with sqlite3.connect(DB_PATH) as conn:

        conn.execute("""
            CREATE TABLE IF NOT EXISTS conversations (
                session_id TEXT PRIMARY KEY,
                history TEXT NOT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)

        conn.commit()


@app.on_event("startup")
def startup():
    init_db()


# --------------------------------------------------
# MEMORY MANAGER
# --------------------------------------------------

def load_history(session_id: str):

    with sqlite3.connect(DB_PATH, timeout=10) as conn:

        row = conn.execute(
            "SELECT history FROM conversations WHERE session_id = ?",
            (session_id,)
        ).fetchone()

    if row is None:
        return []

    try:
        return messages_from_dict(json.loads(row[0]))

    except (ValueError, TypeError, KeyError):
        logger.exception("Invalid conversation history")
        raise HTTPException(
            status_code=500,
            detail="Could not load conversation history."
        )


def save_history(session_id: str, history: list):

    serialized = json.dumps(
        messages_to_dict(history),
        ensure_ascii=False
    )

    with sqlite3.connect(DB_PATH, timeout=10) as conn:

        conn.execute("""
            INSERT INTO conversations (session_id, history, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)

            ON CONFLICT(session_id)
            DO UPDATE SET
                history = excluded.history,
                updated_at = CURRENT_TIMESTAMP
        """, (session_id, serialized))

        conn.commit()


# --------------------------------------------------
# REQUEST MODELS
# --------------------------------------------------

class ChatRequest(BaseModel):

    message: str = Field(min_length=1, max_length=10000)

    session_id: str = Field(min_length=1, max_length=128)


class ResetRequest(BaseModel):

    session_id: str = Field(min_length=1, max_length=128)


# --------------------------------------------------
# CHAT ENDPOINT
# --------------------------------------------------

@app.post("/chat")
def chat_endpoint(req: ChatRequest):

    if not req.message.strip():
        raise HTTPException(
            status_code=400,
            detail="Message cannot be empty."
        )

    try:

        # Load session-specific conversation
        history = load_history(req.session_id)

        start = len(history)

        # Generate chatbot response
        reply = chatbot.chat(req.message, history)

        # Track tools used in this request
        tools = [
            msg.name
            for msg in history[start:]
            if isinstance(msg, ToolMessage) and msg.name
        ]

        # Persist conversation
        save_history(req.session_id, history)

        return {
            "reply": reply,
            "tools": tools,
            "session_id": req.session_id
        }

    except HTTPException:
        raise

    except Exception:

        logger.exception("Chat endpoint failed")

        raise HTTPException(
            status_code=500,
            detail="Something went wrong while processing your message."
        )


# --------------------------------------------------
# RESET ENDPOINT
# --------------------------------------------------

@app.post("/reset")
def reset_chat(req: ResetRequest):

    with sqlite3.connect(DB_PATH, timeout=10) as conn:

        conn.execute(
            "DELETE FROM conversations WHERE session_id = ?",
            (req.session_id,)
        )

        conn.commit()

    return {"ok": True}


# --------------------------------------------------
# STATIC FRONTEND
# --------------------------------------------------

app.mount(
    "/",
    StaticFiles(directory=str(BASE_DIR / "static"), html=True),
    name="static"
)
