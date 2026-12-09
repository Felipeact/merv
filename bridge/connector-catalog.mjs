/**
 * Connectors MERV knows, ready to add from Settings → Connectors → Browse.
 *
 * Each is the company's own hosted MCP server, at the address its own
 * documentation gives. Checked on 2026-12-09: every address answered as an MCP
 * server, and each `auth` is what its sign-in metadata says:
 *   oauth             sign in on the company's site; MERV registers itself
 *                     (OAuth dynamic client registration), nothing to set up
 *   oauth-own-client  sign in too, but the company lets no app register itself:
 *                     you create an OAuth client in its developer console and
 *                     give MERV its ID and secret (setup says where)
 *   token             a key or personal token, sent in `tokenHeader`
 *   none              works with no sign-in (`tokenHeader` takes an optional key)
 *
 * Two more ways, for the Google ones that need an OAuth client:
 *   viaClaude     the claude.ai account has it (Claude's own Google app):
 *                 the account switch brings it in, nothing to set up here
 *   appPassword   Gmail only: a Google app password over IMAP and SMTP,
 *                 MERV's own mail tools (mail.mjs), no client at all
 *
 * Anything else comes from the MCP Registry search (marked as not checked)
 * or is added by hand as a custom connector.
 */

/**
 * @typedef {{
 *   id: string, name: string, author: string, category: string, description: string,
 *   url: string, auth: 'oauth' | 'oauth-own-client' | 'token' | 'none',
 *   tokenHeader?: string, tokenPrefix?: string, tokenHint?: string, setup?: string,
 *   docs: string, viaClaude?: boolean, appPassword?: boolean,
 * }} CatalogEntry
 */

const GOOGLE_SETUP =
  'Google lets no app register itself. In Google Cloud: enable the API and its MCP API, set up the OAuth consent screen, ' +
  'then create an OAuth client of type "Web application" with "Use this client for an AI-powered agent", and add the redirect URI MERV shows here. ' +
  "Paste the client's ID and secret below. Google's MCP servers are in Developer Preview, so your account may need to join it first."

/** @type {CatalogEntry[]} */
export const CATALOG = [
  {
    id: 'notion', name: 'Notion', author: 'Notion', category: 'Productivity',
    description: 'Search, read and update your Notion pages and databases.',
    url: 'https://mcp.notion.com/mcp', auth: 'oauth', docs: 'https://developers.notion.com/docs/mcp',
  },
  {
    id: 'linear', name: 'Linear', author: 'Linear', category: 'Project management',
    description: 'Find, create and update issues, projects and comments in Linear.',
    url: 'https://mcp.linear.app/mcp', auth: 'oauth', docs: 'https://linear.app/docs/mcp',
  },
  {
    id: 'atlassian', name: 'Atlassian (Jira, Confluence)', author: 'Atlassian', category: 'Project management',
    description: 'Search and update Jira issues and Confluence pages.',
    url: 'https://mcp.atlassian.com/v2/mcp', auth: 'oauth',
    docs: 'https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/',
  },
  {
    id: 'asana', name: 'Asana', author: 'Asana', category: 'Project management',
    description: 'Read and manage your Asana tasks, projects and goals.',
    url: 'https://mcp.asana.com/v2/mcp', auth: 'oauth-own-client', docs: 'https://developers.asana.com/docs/using-asanas-mcp-server',
    setup: "Asana lets no app register itself. In Asana's developer console, create an app with MCP access, add the redirect URI MERV shows here, and paste its client ID and secret below.",
  },
  {
    id: 'sentry', name: 'Sentry', author: 'Sentry', category: 'Developer tools',
    description: 'Look into errors, issues and releases in your Sentry projects.',
    url: 'https://mcp.sentry.dev/mcp', auth: 'oauth', docs: 'https://docs.sentry.io/product/sentry-mcp/',
  },
  {
    id: 'github', name: 'GitHub', author: 'GitHub', category: 'Developer tools',
    description: 'Repositories, issues, pull requests and code search on GitHub.',
    url: 'https://api.githubcopilot.com/mcp/', auth: 'token', tokenHeader: 'Authorization', tokenPrefix: 'Bearer ',
    tokenHint: 'A GitHub personal access token (github.com → Settings → Developer settings → Personal access tokens). Give it only the repositories and permissions MERV needs.',
    docs: 'https://github.com/github/github-mcp-server',
  },
  {
    id: 'vercel', name: 'Vercel', author: 'Vercel', category: 'Developer tools',
    description: 'Your Vercel projects, deployments and their logs.',
    url: 'https://mcp.vercel.com', auth: 'oauth', docs: 'https://vercel.com/docs/mcp/vercel-mcp',
  },
  {
    id: 'netlify', name: 'Netlify', author: 'Netlify', category: 'Developer tools',
    description: 'Create, deploy and manage your Netlify sites.',
    url: 'https://netlify-mcp.netlify.app/mcp', auth: 'oauth', docs: 'https://docs.netlify.com/build/build-with-ai/netlify-mcp-server/',
  },
  {
    id: 'cloudflare', name: 'Cloudflare', author: 'Cloudflare', category: 'Developer tools',
    description: 'Your Cloudflare account: Workers, DNS, storage and the rest of its API.',
    url: 'https://mcp.cloudflare.com/mcp', auth: 'oauth', docs: 'https://developers.cloudflare.com/agents/model-context-protocol/',
  },
  {
    id: 'stripe', name: 'Stripe', author: 'Stripe', category: 'Payments',
    description: 'Customers, payments, invoices and products in your Stripe account.',
    url: 'https://mcp.stripe.com', auth: 'oauth', docs: 'https://docs.stripe.com/mcp',
  },
  {
    id: 'paypal', name: 'PayPal', author: 'PayPal', category: 'Payments',
    description: 'Invoices, orders, payments and disputes in your PayPal business account.',
    url: 'https://mcp.paypal.com/mcp', auth: 'oauth', docs: 'https://developer.paypal.com/tools/mcp-server/',
  },
  {
    id: 'square', name: 'Square', author: 'Square', category: 'Payments',
    description: 'Payments, orders, catalog and customers in your Square account.',
    url: 'https://mcp.squareup.com/mcp', auth: 'oauth', docs: 'https://developer.squareup.com/docs/mcp',
  },
  {
    id: 'zapier', name: 'Zapier', author: 'Zapier', category: 'Automation',
    description: 'Run the actions you set up in Zapier across thousands of apps.',
    url: 'https://mcp.zapier.com/api/mcp/mcp', auth: 'oauth', docs: 'https://zapier.com/mcp',
  },
  {
    id: 'canva', name: 'Canva', author: 'Canva', category: 'Design',
    description: 'Find, create and edit designs in your Canva account.',
    url: 'https://mcp.canva.com/mcp', auth: 'oauth', docs: 'https://www.canva.dev/docs/mcp/',
  },
  {
    id: 'webflow', name: 'Webflow', author: 'Webflow', category: 'Design',
    description: 'Your Webflow sites, pages and CMS collections.',
    url: 'https://mcp.webflow.com/mcp', auth: 'oauth', docs: 'https://developers.webflow.com/mcp/reference/overview',
  },
  {
    id: 'monday', name: 'monday.com', author: 'monday.com', category: 'Project management',
    description: 'Boards, items and updates in your monday.com workspace.',
    url: 'https://mcp.monday.com/mcp', auth: 'oauth', docs: 'https://developer.monday.com/apps/docs/mondaycom-mcp-integration',
  },
  {
    id: 'intercom', name: 'Intercom', author: 'Intercom', category: 'Communication',
    description: 'Search conversations and contacts in your Intercom workspace.',
    url: 'https://mcp.intercom.com/mcp', auth: 'oauth', docs: 'https://developers.intercom.com/docs/guides/mcp',
  },
  {
    id: 'hubspot', name: 'HubSpot', author: 'HubSpot', category: 'Sales',
    description: 'Contacts, companies and deals in your HubSpot CRM.',
    url: 'https://mcp.hubspot.com', auth: 'oauth-own-client', docs: 'https://developers.hubspot.com/mcp',
    setup: "HubSpot lets no app register itself. In HubSpot's developer account, create an MCP auth app, add the redirect URI MERV shows here, and paste its client ID and secret below.",
  },
  {
    id: 'gmail', name: 'Gmail', author: 'Google', category: 'Communication',
    description: 'Search your mail, read whole threads, and draft replies.',
    url: 'https://gmailmcp.googleapis.com/mcp/v1', auth: 'oauth-own-client', setup: GOOGLE_SETUP, viaClaude: true, appPassword: true,
    docs: 'https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server',
  },
  {
    id: 'google-calendar', name: 'Google Calendar', author: 'Google', category: 'Productivity',
    description: 'Your calendars and events: find, create and change them.',
    url: 'https://calendarmcp.googleapis.com/mcp/v1', auth: 'oauth-own-client', setup: GOOGLE_SETUP, viaClaude: true,
    docs: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
  },
  {
    id: 'google-drive', name: 'Google Drive', author: 'Google', category: 'Productivity',
    description: 'Search and read the files in your Google Drive.',
    url: 'https://drivemcp.googleapis.com/mcp/v1', auth: 'oauth-own-client', setup: GOOGLE_SETUP, viaClaude: true,
    docs: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
  },
  {
    id: 'hugging-face', name: 'Hugging Face', author: 'Hugging Face', category: 'AI',
    description: 'Search models, datasets, papers and Spaces on Hugging Face.',
    url: 'https://huggingface.co/mcp', auth: 'none', tokenHeader: 'Authorization', tokenPrefix: 'Bearer ',
    tokenHint: 'Optional: a Hugging Face access token, for your own private models and higher limits.',
    docs: 'https://huggingface.co/settings/mcp',
  },
  {
    id: 'context7', name: 'Context7', author: 'Upstash', category: 'Developer tools',
    description: 'Up-to-date documentation and code examples for programming libraries.',
    url: 'https://mcp.context7.com/mcp', auth: 'none', tokenHeader: 'CONTEXT7_API_KEY',
    tokenHint: 'Optional: a Context7 API key, for higher limits.', docs: 'https://context7.com',
  },
  {
    id: 'deepwiki', name: 'DeepWiki', author: 'Cognition', category: 'Developer tools',
    description: "Ask about any public GitHub repository's code and documentation.",
    url: 'https://mcp.deepwiki.com/mcp', auth: 'none', docs: 'https://docs.devin.ai/work-with-devin/deepwiki-mcp',
  },
]

export const catalogEntry = (id) => CATALOG.find((c) => c.id === id) ?? null
