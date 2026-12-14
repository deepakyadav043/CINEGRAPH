import os
import certifi
from dotenv import load_dotenv
from rich import print


load_dotenv()
os.environ["SSL_CERT_FILE"] = certifi.where()

REQUIRED_ENV_VARS = [
    "GOOGLE_API_KEY",
    "NEO4J_URI",
    "NEO4J_USERNAME",
    "NEO4J_PASSWORD",
    "PINECONE_API_KEY",
    "PINECONE_INDEX_NAME",
]
missing = [var for var in REQUIRED_ENV_VARS if not os.getenv(var)]
if missing:
    raise ValueError(f"Missing required environment variables: {', '.join(missing)}")

GOOGLE_API_KEY = os.getenv("GOOGLE_API_KEY")
index_name = os.getenv("PINECONE_INDEX_NAME")

from langchain_google_genai import GoogleGenerativeAIEmbeddings
from langchain_neo4j import Neo4jGraph
from langchain_neo4j.chains.graph_qa.cypher import extract_cypher
from langchain_pinecone import PineconeVectorStore
from langchain_core.tools import tool
from langchain.chat_models import init_chat_model
from langchain_core.prompts import ChatPromptTemplate, MessagesPlaceholder
from langchain_core.messages import HumanMessage, ToolMessage
from langchain_core.output_parsers import StrOutputParser

embeddings = GoogleGenerativeAIEmbeddings(
    model="gemini-embedding-001",
    google_api_key=GOOGLE_API_KEY,
)

graph = Neo4jGraph(
    url=os.getenv("NEO4J_URI"),
    username=os.getenv("NEO4J_USERNAME"),
    password=os.getenv("NEO4J_PASSWORD"),
    database=os.getenv("NEO4J_DATABASE") or "neo4j",
)

vector_store = PineconeVectorStore.from_existing_index(
    index_name=index_name,
    embedding=embeddings,
)


import json

@tool
def vector_tool(query: str, k: int = 5) -> str:
    """
    Search the Pinecone vector database for movie plot summaries, scene descriptions,
    themes, and narrative details. Use this when the user asks about what happens
    in a story, specific actions, or thematic queries.
    """
    print("Vector Tool calling...")
    docs = vector_store.similarity_search(query, k=k)
    if not docs:
        return "No relevant movie plot chunks found."

    formatted_results = []
    for i, doc in enumerate(docs):
        title = doc.metadata.get("Title", "Unknown")
        genre = doc.metadata.get("Genre", "Unknown")
        year = doc.metadata.get("Release Year", "Unknown")
        formatted_results.append(
            f"[Result {i}]\nMovie: {title} ({year})\nGenre: {genre}\nPlot: {doc.page_content}\n"
        )
    return "\n\n".join(formatted_results)


@tool
def graph_tool(cypher_query: str) -> str:
    """
    Execute a read-only Cypher query against the Neo4j Movie Knowledge Graph.
    Schema:
    - (:Person {name})-[:DIRECTED]->(:Movie {title, releaseYear, origin, wikiPage})
    - (:Person {name})-[:ACTED_IN]->(:Movie {title, releaseYear, origin, wikiPage})
    - (:Movie {title})-[:HAS_GENRE]->(:Genre {name})

    Rules:
    - Use case-insensitive matching: WHERE toLower(m.title) CONTAINS toLower('...')
    - Return specific columns using AS aliases (e.g., RETURN p.name AS Director, m.title AS Movie)
    """
    print("Graph Tool calling...")
    clean_cypher = extract_cypher(cypher_query)
    try:
        print(f"Executing Cypher -> {clean_cypher}")
        results = graph.query(clean_cypher)

        print("\nNEO4J RAW RESULTS:")
        print(results)

        if results:
            return str(results)
        return "No graph records found for this query."
    except Exception as e:
        print(f"Neo4j Error: {e}")
        return f"Error executing Cypher query: {e}"


model = init_chat_model(
    "gemini-3.5-flash-lite",
    model_provider="google_genai",
)
str_parser = StrOutputParser()

tools = [vector_tool, graph_tool]
tools_with_name = {t.name: t for t in tools}
llm_with_tools = model.bind_tools(tools)

system_prompt_text = """You are an advanced Movie Intelligence Assistant powered by a Hybrid GraphRAG architecture.

You have access to two specialized tools:
1. `graph_tool`:
   - Use for structured, relational, and factual questions (e.g., directors, cast members, release years, genres, cross-movie connections).
   - Generate precise, read-only Cypher queries following the graph schema.
2. `vector_tool`:
   - Use for semantic, thematic, and descriptive questions (e.g., plot summaries, specific scenes, storylines, emotions, narrative details).

CORE GUIDELINES:
- **Parallel Tool Calling**: If a user's question asks for both factual data (director, year, genre) AND story details, call BOTH tools in parallel.
- **Handling Missing Data / 0 Records**: If tools return no records or no relevant plot chunks, politely inform the user.
- Never hallucinate or invent facts.
- **Synthesize & Format**: Always summarize raw tool outputs into clear, professional, and well-structured markdown (using bullet points and bold highlights). Never leave your final response empty.
- **Conversational Memory**: Maintain full context across multi-turn questions."""

prompt_template = ChatPromptTemplate.from_messages([
    ("system", system_prompt_text),
    MessagesPlaceholder(variable_name="messages"),
])

chain_with_tools = prompt_template | llm_with_tools
chain_without_tools = prompt_template | model

message_history = []


from typing import Optional

def chat(user_input: str, history: Optional[list] = None) -> str:

    if history is None:
        history = message_history

    checkpoint = len(history)

    try:
        history.append(HumanMessage(content=user_input))

        # STEP 1: Initial LLM response
        ai_response = chain_with_tools.invoke(
            {"messages": history}
        )

        # STEP 2: Tool execution loop
        max_iterations = 5

        for iteration in range(max_iterations):

            print(f"\nTool Calling Round: {iteration + 1}")

            # Preserve AI response in conversation history
            history.append(ai_response)

            # If no more tool calls, return final answer
            if not ai_response.tool_calls:

                answer = str_parser.invoke(ai_response)

                if answer and answer.strip():
                    history.append(ai_response)
                    return answer

                return "Sorry, I couldn't generate a response."

            # Execute all requested tools
            for tool_call in ai_response.tool_calls:

                tool_name = tool_call["name"]
                tool_args = tool_call["args"]
                tool_id = tool_call["id"]

                print(f"\nCalling Tool: {tool_name}")
                print(f"Arguments: {tool_args}")

                selected_tool = tools_with_name.get(tool_name)

                if selected_tool is None:
                    tool_output = f"Unknown tool: {tool_name}"

                else:
                    tool_output = selected_tool.invoke(tool_args)

                print(f"\n{tool_name} OUTPUT:")
                print(tool_output)

                # Send tool output back to LLM
                history.append(
                    ToolMessage(
                        content=str(tool_output),
                        name=tool_name,
                        tool_call_id=tool_id,
                    )
                )

            # STEP 3: Ask LLM what to do next
            print("\nSending tool results back to Gemini...")

            ai_response = chain_with_tools.invoke(
                {"messages": history}
            )

        return (
            "Maximum tool-calling iterations reached. "
            "Please try a more specific question."
        )

    except Exception as e:

        del history[checkpoint:]

        print(f"\nCHAT ERROR: {repr(e)}")

        raise

if __name__ == "__main__":
    print("Welcome to CHATBOT")
    while True:
        user_query = input("You: ").strip()
        if user_query.lower() in ["exit", "quit", "9"]:
            print("\nGoodbye!\n")
            break
        if not user_query:
            continue
        print(f"\nAI: {chat(user_query)}\n")
