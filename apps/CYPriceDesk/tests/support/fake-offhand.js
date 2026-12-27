// Replaces globalThis.fetch with a stand-in for Offhand's sign-in and task tools. Anything else that is asked for fails, so a test never reaches the network.
export function installFakeOffhand() {
  const original = globalThis.fetch;
  const fake = {
    calls: [], tasks: [], agents: [{name: 'dot', label: 'Dot'}, {name: 'chatgpt', label: 'ChatGPT'}],
    allowed: false, access: 'access-1', refresh: 'refresh-1', renewals: 0,
    down: false,          // 連不上
    dropAnswer: false,    // 任務有建立，但回應在半路不見
    stream: false,        // 用 event stream 回答
    restore: () => { globalThis.fetch = original; },
    finish(task, note, status = 'done') { Object.assign(task, {status, isDone: status === 'done', agentNote: note}); }
  };
  const reply = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json'}});
  const tokens = () => ({access_token: fake.access, refresh_token: fake.refresh, expires_in: 3600});
  const tool = (name, args) => {
    if (name === 'add_task') {
      if (!fake.agents.some(a => a.name === args.assignTo)) return {isError: true, content: [{type: 'text', text: `No agent goes by ${args.assignTo}: ${fake.agents.map(a => a.name).join(', ')}`}]};
      const task = {uuid: crypto.randomUUID(), title: args.title, details: args.details, assignedTo: args.assignTo, status: 'open', isDone: false, agentNote: null};
      fake.tasks.push(task);
      return {structuredContent: {uuid: task.uuid, title: task.title}};
    }
    if (name === 'list_todos') {
      const found = args.task ? fake.tasks.filter(t => args.task.split(',').includes(t.uuid)) : args.query ? fake.tasks.filter(t => t.title.includes(args.query)) : [];
      return {content: [{type: 'text', text: JSON.stringify({count: found.length, agents: fake.agents, tasks: found})}]};
    }
    if (name === 'update_task') { Object.assign(fake.tasks.find(t => t.uuid === args.uuid), {status: args.status, isDone: true, closedWith: args.note}); return {structuredContent: {ok: true}}; }
    throw new Error('unexpected tool ' + name);
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.origin !== 'https://offhandapp.com') throw new Error('unexpected host ' + url.host);
    if (fake.down) throw new Error('offline');
    if (url.pathname === '/oauth/device_authorization') return reply({device_code: 'device-1', client_id: 'client-1', verification_uri_complete: 'https://offhandapp.com/device?code=ABCD', interval: 5, expires_in: 600});
    if (url.pathname === '/oauth/token') {
      const form = new URLSearchParams(init.body);
      if (form.get('grant_type') === 'refresh_token') {
        if (form.get('refresh_token') !== fake.refresh || form.get('client_id') !== 'client-1') return reply({error: 'invalid_grant'}, 400);
        fake.renewals++; fake.access = `access-${fake.renewals + 1}`; fake.refresh = `refresh-${fake.renewals + 1}`;
        return reply(tokens());
      }
      return fake.allowed ? reply(tokens()) : reply({error: 'authorization_pending'}, 400);
    }
    if (init.headers.authorization !== `Bearer ${fake.access}`) return reply({error: 'invalid_token'}, 401);
    const {params: {name, arguments: args}} = JSON.parse(init.body);
    fake.calls.push({name, args});
    const result = tool(name, args), message = {jsonrpc: '2.0', id: 1, result};
    if (name === 'add_task' && fake.dropAnswer) throw new Error('connection lost');
    if (fake.stream) return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, {headers: {'content-type': 'text/event-stream'}});
    return reply(message);
  };
  return fake;
}
