import { createHash, randomUUID } from 'node:crypto';
import { arr, int, map, obj as object, oneOf, opt, str, unknown, unsafe } from '@earendil-works/pi-schema';
import { defineExtension, defineTool, section, type ToolExecutionApi, type ToolExecutionResult } from '@earendil-works/pi-durable';
import type { Context } from '@earendil-works/chord/context';
import { toLlmContent } from '@earendil-works/pi-mcp';

export type Bridge = {
  epoch: () => string;
  task: (conversationId: number) => Promise<string>;
  call: (path: string, payload: unknown, signal?: AbortSignal) => Promise<any>;
};
const s = str();
const any = unknown();

export const specifications = [
  {name:'shinbot_help',description:'Read current ShinBot product help. Read the plugins topic before authoring a plugin; it includes the manifest schema and a complete executable MCP example. Use status for live configuration and bots list for current profiles.',parameters:object({topic:oneOf(['overview','bots','interface','plugins','approvals','storage','updates'])})},
  {name:'updates',description:'Read the last release check or check official GitHub and PyPI for a new stable ShinBot version. Read-only; applying an update requires the owner to run the host CLI, not a Computer command.',parameters:object({operation:oneOf(['status','check'])})},
  {name:"bots", description:"List bot profiles and templates. Create or edit profiles, export a bot or group, save a portable template to the local library, or install one after approval. Profiles define a name, role, starter prompts and browser sharing (private, group, shared). Does not copy credentials, conversations or memories.",parameters:object({operation:oneOf(["list","templates","save","install","export","save_template"]),id:opt(s),group_id:opt(s),profile:opt(map(any)),template:opt(map(any))})},
  { name: 'status', description: 'Read ShinBot identity, settings, permissions, jobs and available capabilities.', parameters: object({}) },
  { name: 'list_files', description: 'List files using a relative workspace path, such as plugins/example. Use . for the workspace root.', parameters: object({ path: opt(s) }) },
  { name: 'read_file', description: 'Read a UTF-8 file using a relative workspace path. Do not prefix /workspace or use parent traversal.', parameters: object({ path: s }) },
  { name: 'attach_file', description: 'Attach an existing Computer workspace file to this conversation. Use a relative path; optional name changes its displayed filename. Images appear inline and other files can be downloaded. Limit 10 MB. Create files with write_file or an approved command first. Attach only files meant for the owner, never credentials. The UI displays the attachment automatically; do not repeat it as a Markdown image. For a browser screenshot, use browser operation screenshot instead.', parameters: object({ path: s, name: opt(s) }) },
  { name: 'write_file', description: 'Write UTF-8 text using a relative workspace path such as plugins/example/server.py. Do not prefix /workspace. Does not change the running ShinBot application.', parameters: object({ path: s, content: s }) },
  { name: 'run_command', description: 'Run a shell command in the Computer workspace. Requires permission; commands have network and workspace access.', parameters: object({ command: s, timeout: opt(int({ minimum: 1, maximum: 300 })) }) },
  { name: 'desktop', description: 'Use the optional Linux desktop. Check status browser.desktop first; when unavailable use browser and file tools. Observe returns a full screen image. Screenshot attaches it to chat. Launch opens files, terminal or browser. Click/type/press/scroll require a fresh desktop observation. Coordinates refer to the 1280x800 screen. Human takeover blocks these tools. Auto and Ask require approval for desktop input.', parameters: object({ operation: oneOf(['observe','screenshot','launch','click','type','press','scroll']), application: opt(oneOf(['files','terminal','browser'])), x: opt(int()), y: opt(int()), button: opt(s), text: opt(s), key: opt(s), direction: opt(s), amount: opt(int()), name: opt(s) }) },
  { name: 'browser', description: 'Use the shared browser. Observe returns visible text and an image for the model only. Use screenshot to capture the current viewport and attach it visibly to this chat, optionally with name. Human takeover blocks agent access. Use current observed selectors; never act on a stale page. Close releases your browser and keeps saved sign-ins. Successful tasks close their browser automatically unless disabled in Settings.', parameters: object({ operation: oneOf(['observe','goto','tabs','click','fill','press','back','close','screenshot']), url: opt(s), selector: opt(s), text: opt(s), key: opt(s), name: opt(s) }) },
  { name: 'notes', description: 'Search, save or delete visible notebook pages. Supply the current revision when editing.', parameters: object({ operation: oneOf(['search','save','delete']), query: opt(s), id: opt(s), title: opt(s), body: opt(s), revision: opt(int()) }) },
  { name: 'memory', description: 'Search explicitly saved personal facts; remember requested useful facts or forget a memory by ID.', parameters: object({ operation: oneOf(['search','remember','forget']), query: opt(s), text: opt(s), id: opt(s) }) },
  { name: 'jobs', description: 'List, create or pause scheduled responsibilities. A job inherits this task\'s permissions.', parameters: object({ operation: oneOf(['list','create','pause']), id: opt(s), job: opt(object({ name:s,prompt:s,kind:oneOf(['cron','interval','once']),spec:s,timezone:s })) }) },
  { name: 'interface', description: 'Change ShinBot’s own interface when the owner asks. Always read first: it returns the current theme, layout, CSS, pages and every valid choice. Every change applies at once and can be undone; only page code in Ask mode waits for approval. theme: {preset} and/or {light:{background,surface,sidebar,text,border,accent,button},dark:{…},mode,font,radius,density,text_size}; six-digit hex colours, contrast is checked, give both light and dark unless one mode is wanted. layout: {navigation:{order,hidden,labels},home:[sections],chat_width,sidebar,sidebar_width,greeting}. css: complete replacement of the custom CSS, for touches theme and layout cannot express; no url(), text or imports. save_page adds or replaces a page: {id,title,icon (Lucide name),placement,html,height}. placement page = own screen in the navigation, home = card on Home, panel = beside every chat, chat = shown inline in this conversation, good for charts, calculators and visual answers. html is body markup with inline <style> and <script>, without a heading for the title, which the app shows above it; nothing loads from the internet, so embed data and draw charts with SVG or canvas. Style with the theme variables --ink --muted --surface --line --accent --primary --on-primary --radius so it follows the theme. Page API: shinbot.storage.get/set/delete(key,value) keeps JSON; shinbot.data("tasks"|"jobs"|"notes"|"bots") reads ShinBot data after the owner allows it for this version of the page; shinbot.on("data",fn) runs when stored data changes; shinbot.compose(text) puts a draft in the chat box and shinbot.open(view) changes screen, both only right after the owner clicks something on the page; shinbot.toast(text); shinbot.resize(height). edit_page applies edits [{old,new}] to an existing page. set_data and get_data {id,key,value} let you, or a scheduled job, feed a page; restore_data {id} puts back what bots overwrote. Also read_page, remove_page, history, undo, redo, restore {revision}, reset.', parameters: object({ operation: oneOf(['read','theme','layout','css','save_page','read_page','edit_page','remove_page','get_data','set_data','restore_data','history','undo','redo','restore','reset']), theme: opt(map(any)), layout: opt(map(any)), css: opt(s), page: opt(object({ id:s,title:opt(s),icon:opt(s),placement:opt(oneOf(['page','home','panel','chat'])),html:opt(s),height:opt(int()) })), id: opt(s), edits: opt(arr(object({old:s,new:s}))), key: opt(s), value: opt(any), revision: opt(int()) }) },
  { name: 'plugins', description: 'Discover marketplace plugins, read skills, stage a tested Computer directory with operation=stage,path=plugins/example or using files {"shinbot-plugin.json":"<manifest JSON>","LICENSE":"<license text>","server.py":"<full code>"}, install a catalog version or activate it. A package needs shinbot-plugin.json and LICENSE. Use kind skill with SKILL.md, mcp with a Python tool server, or extension for sidebar pages, themes, UI patches and lifecycle hooks. Read shinbot_help plugins for the UI SDK and hook contract. Connect MCP using server {transport:stdio,command,args} or {transport:http|sse,url}; enter secrets through Plugins UI. Install standard skills with command npx skills add SOURCE --skill NAME and the verified upstream license. Select access {mode:bots,bots:[BOT_ID]} or {mode:shared,bots:[]}. Inspect another agent’s public GitHub link with inspect_source {url}. Import a portable skill or command with import_source {url:pinned commit URL,path:candidate path}. Executable extensions need an adapter, dependency review and tests before staging. New capabilities load in new chats. Read skill references using path. Use learn {name,description,instructions,evidence:[action IDs]} to stage a tested reusable procedure for this bot; status lists evidence IDs. One proposal per task, three per bot per day. Omit secrets and task-specific personal facts. Additional packaged dependencies require a host-reviewed runner.', parameters: object({ operation: oneOf(['search','read_skill','stage','install','activate','connect_mcp','install_skills','set_access','inspect_source','import_source','learn']), id: opt(s), version:opt(s), marketplace:opt(s), url:opt(s), path:opt(s), name:opt(s), command:opt(s), license:opt(s), server:opt(map(any)), access:opt(object({mode:oneOf(['shared','bots']),bots:arr(s)})), description:opt(s), instructions:opt(s), evidence:opt(arr(s)), files: opt(map(s)) }) },
];

function remoteTool(spec: {name: string; description: string; parameters: any}, remoteName: string, bridge: Bridge) {
  return defineTool({ ...spec, replay: 'safe', execute: async (args: any, api: ToolExecutionApi, context: Context): Promise<ToolExecutionResult> => {
    const identity = await api.memo('shinbot-action', { id: randomUUID(), epoch: bridge.epoch() }, context);
    let waitUntil: number | undefined;
    const taskId = await bridge.task(api.conversationId);
    const payload = { ...identity, task_id: taskId, tool: remoteName, args };
    let lastStatus = "";
    let delay = 500;
    while (true) {
      context.abortSignal?.throwIfAborted();
      const result = await bridge.call('/internal/actions', payload, context.abortSignal);
      if(result.status==='pending' && result.error==='Waiting for the shared browser.') waitUntil ??= await api.memo('shinbot-browser-wait-until', Date.now()+600000, context);
      if(result.status==='pending' && result.error==='Waiting for the shared browser.' && waitUntil !== undefined && Date.now()>waitUntil) return {output:[{type:'text' as const,text:'The browser is still in use. Ask the owner to hand back control or finish the other task, then try again.'}],isError:true};
      if (result.status === 'completed') {
        const content = Array.isArray(result.result?.content) ? toLlmContent(result.result) : [{ type: 'text' as const, text: JSON.stringify(result.result) }];
        return { output: content, isError: result.result?.isError === true };
      }
      if (!['pending','approved','executing','retrying'].includes(result.status)) {
        return { output: [{ type: 'text' as const, text: result.error || `Action ${result.status}. Do not repeat uncertain actions.` }], isError: true };
      }
      if (lastStatus !== result.status) {
        await api.details({ actionId: identity.id, status: result.status }, context);
        lastStatus = result.status; delay = 500;
      } else delay = Math.min(delay * 1.5, 5000);
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(context.abortSignal?.reason); };
        const timer = setTimeout(() => { context.abortSignal?.removeEventListener('abort', abort); resolve(); }, delay);
        context.abortSignal?.addEventListener('abort', abort, { once: true });
      });
    }
  }});
}

export function coreExtension(bridge: Bridge) {
  return defineExtension({ name: 'shinbot-core-v1', sections: [section('identity', () => 'Use the provided general-purpose tools and respect persisted permissions. Your name and role come from your bot profile.', {tag:false})],
    tools: specifications.map(spec => remoteTool(spec, spec.name, bridge)) });
}

export function pluginExtension(plugin: any, bridge: Bridge) {
  const name = `plugin:${plugin.id}:${plugin.version}`;
  const tools = ['mcp','builtin','extension'].includes(plugin.kind) ? plugin.tools.map((tool: any) => remoteTool({
    name: plugin.server ? `mcp__${plugin.id.replaceAll('-', '_').slice(0,20)}__${tool.name.replace(/[^a-zA-Z0-9_]/g,'_').slice(0,24)}_${createHash('sha256').update(plugin.id+'\0'+tool.name).digest('hex').slice(0,8)}` : `plg__${plugin.id.replaceAll('-', '_')}__${tool.name}`, description: tool.description || tool.name,
    parameters: unsafe(plugin.server ? tool.input_schema : { ...tool.input_schema, additionalProperties: false }),
  }, `${name}:${tool.name}`, bridge)) : [];
  return defineExtension({ name, tools });
}
