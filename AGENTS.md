# Project Context

- 로컬 에이전트 클라이언트: React + Vite + Electron + pi-durable

---

# Tech Stack

- Framework: React.js 19
- Build Tool: Vite 6
- Language: TypeScript 5.9
- Styling: Tailwind CSS 3
- Agent Harness: @earendil-works/pi-durable
- LLM API: @earendil-works/pi-ai (OpenAI compatible)
- Desktop: Electron 39

# Commands

- `npm run dev`: Start the development server
- `npm run build`: Build for production
- `npm run build:electron`: Package with electron-builder

# Code Style

- see @rules/code-style.md for code style

# Do Not Section

- Do not commit directly to the branch.
- Do not edit files, commit, or push directly on `main`.
- Before making changes, check the current branch. Use `dev` by default; if on `main`, switch to `dev` while preserving local changes before editing.