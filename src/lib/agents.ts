/**
 * MERV is one agent with many tools. The dashboard presents those tools as six
 * specialist "agents" so you can see at a glance what kind of work is going on.
 * This is the single place that decides which agent a tool belongs to.
 */

export type AgentId = 'coding' | 'research' | 'memory' | 'browser' | 'task' | 'system'

export type AgentInfo = {
  id: AgentId
  name: string
  colour: string
  blurb: string
  tools: string
}

export const AGENTS: AgentInfo[] = [
  {
    id: 'coding',
    name: 'Coding Agent',
    colour: '#2ef2a0',
    blurb: 'Reads, searches and (with writes enabled) edits files and runs commands in the workspace.',
    tools: 'Read · Grep · Glob · Bash · Write · Edit',
  },
  {
    id: 'research',
    name: 'Research Agent',
    colour: '#35c8ff',
    blurb: 'Searches the web and reads pages; uses any search MCP servers you have (Exa, Serper, SerpAPI).',
    tools: 'WebSearch · WebFetch · search servers',
  },
  {
    id: 'memory',
    name: 'Memory Agent',
    colour: '#b07bff',
    blurb: 'Saves and recalls long-term facts about you, stored locally in ~/.merv/memory.json.',
    tools: 'memory_search · memory_save · memory_forget',
  },
  {
    id: 'browser',
    name: 'Browser Agent',
    colour: '#ffa53a',
    blurb: 'Drives your own signed-in Chrome through the Claude extension, and opens pages as blades.',
    tools: 'chrome_* · blade · probe_url',
  },
  {
    id: 'task',
    name: 'Task Agent',
    colour: '#4f8bff',
    blurb: 'Keeps the task board and the mission timeline: adds, completes and schedules.',
    tools: 'task_* · schedule_* · dashboard_status',
  },
  {
    id: 'system',
    name: 'System Agent',
    colour: '#25e6c8',
    blurb: 'Everything else: the interface itself, the camera, image generation, your phone and other MCP servers.',
    tools: 'ui_* · display · look · other MCP servers',
  },
]

export const agentById = Object.fromEntries(AGENTS.map((a) => [a.id, a])) as Record<AgentId, AgentInfo>

const RESEARCH_SERVERS = /^(exa|exa-code|serper|serpapi|tavily|brave|perplexity|firecrawl)/i

export function agentFor(tool: string): AgentId {
  if (/^(Read|Grep|Glob|Bash|Write|Edit|MultiEdit|NotebookEdit|BashOutput|TaskOutput)$/.test(tool)) return 'coding'
  if (/^(WebSearch|WebFetch)$/.test(tool)) return 'research'
  if (tool.startsWith('mcp__')) {
    const [, server, name = ''] = tool.split('__')
    if (server === 'merv_dash') return /^memory_/.test(name) ? 'memory' : 'task'
    if (server === 'merv_chrome' || /playwright|puppeteer|browser/i.test(server)) return 'browser'
    if (server === 'merv' && /^(blade|probe_url)/.test(name)) return 'browser'
    if (RESEARCH_SERVERS.test(server)) return 'research'
  }
  return 'system'
}
