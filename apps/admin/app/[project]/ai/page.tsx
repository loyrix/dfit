import { AdminShell } from "../../components/shell";
import { logmyplateSource } from "../../sources/logmyplate";
import {
  Badge,
  EmptyState,
  Metric,
  PageHeader,
  SectionTabs,
  formatDate,
} from "../../components/ui";
import {
  activatePromptAction,
  createPromptAction,
  setDefaultModelAction,
  updateAiChatSettingsAction,
  updateAiScanConfigAction,
  updateModelAction,
  updatePromptAction,
} from "../../lib/actions";
import {
  adminGet,
  type AiChatSettings,
  type AiChatUsage,
  type AiModel,
  type AiPrompt,
  type AiScanConfig,
} from "../../lib/api";
import { createMutationKey } from "../../lib/idempotency";

export const dynamic = "force-dynamic";

type AiSearchParams = {
  section?: string;
  modelQuery?: string;
  modelStatus?: string;
  promptQuery?: string;
  promptStatus?: string;
};

export default async function AiPage({
  params: projectParams,
  searchParams,
}: {
  params: Promise<{ project: string }>;
  searchParams?: Promise<AiSearchParams>;
}) {
  const { project } = await projectParams;
  const params = (await searchParams) ?? {};
  const [{ models }, { prompts }, { settings }, { config: scanConfig }, chatUsage] =
    await Promise.all([
      adminGet<{ models: AiModel[] }>("/admin/ai/models"),
      adminGet<{ prompts: AiPrompt[] }>("/admin/ai/prompts"),
      adminGet<{ settings: AiChatSettings }>("/admin/ai/chat-settings"),
      adminGet<{ config: AiScanConfig }>("/admin/ai/scan-config"),
      adminGet<AiChatUsage>("/admin/ai/chat-usage?limit=200"),
    ]);
  const activeModel = models.find((model) => model.isDefault);
  const activePrompts = prompts.filter((prompt) => prompt.isActive);
  const filteredModels = filterModels(models, params);
  const filteredPrompts = filterPrompts(prompts, params);
  const section =
    params.section === "prompts"
      ? "prompts"
      : params.section === "chat"
        ? "chat"
        : params.section === "chat-usage"
          ? "chat-usage"
          : "models";

  return (
    <AdminShell project={logmyplateSource}>
      <PageHeader
        eyebrow="Vertex AI"
        title="AI controls"
        description="Switch the active Vertex Gemini model, tune safe generation parameters, manage prompt versions, and configure AI chat behaviour."
      />

      <section className="grid metrics">
        <Metric
          label="Default model"
          value={activeModel?.displayName ?? "None"}
          sub={activeModel?.model}
        />
        <Metric label="Enabled models" value={models.filter((model) => model.enabled).length} />
        <Metric
          label="Active prompts"
          value={activePrompts.length || "None"}
          sub={activePrompts.map((prompt) => prompt.key).join(", ") || "No prompt active"}
        />
        <Metric
          label="Prompt drafts"
          value={prompts.filter((prompt) => prompt.status === "draft").length}
        />
      </section>

      <SectionTabs
        items={[
          {
            href: `/${project}/ai?section=models`,
            label: "Models",
            detail: "Default, fallback, generation, pricing",
            active: section === "models",
          },
          {
            href: `/${project}/ai?section=prompts`,
            label: "Prompts",
            detail: "Active preview, drafts, activation",
            active: section === "prompts",
          },
          {
            href: `/${project}/ai?section=chat`,
            label: "Chat",
            detail: "Session limits, memory",
            active: section === "chat",
          },
          {
            href: `/${project}/ai?section=chat-usage`,
            label: "Chat usage",
            detail: "Who opened chat, message counts",
            active: section === "chat-usage",
          },
        ]}
      />

      {section === "chat-usage" ? (
        <>
          <section className="grid metrics">
            <Metric
              label="Users who opened chat"
              value={chatUsage.totals.usersOpened}
              sub={`${chatUsage.totals.usersEngaged} sent at least one message`}
            />
            <Metric
              label="Sessions"
              value={chatUsage.totals.totalSessions}
              sub={`${chatUsage.totals.abandonedSessions} closed without a message`}
            />
            <Metric
              label="Messages sent"
              value={chatUsage.totals.totalUserMessages}
              sub="User messages, excluding the greeting"
            />
            <Metric
              label="Last 7 days"
              value={chatUsage.totals.sessions7d}
              sub={`${chatUsage.totals.users7d} ${
                chatUsage.totals.users7d === 1 ? "user" : "users"
              }`}
            />
          </section>

          <section className="panel">
            <div className="section-head">
              <h2 className="text-xl font-bold">AI chat usage by user</h2>
              <span className="muted text-sm">{chatUsage.users.length} shown</span>
            </div>
            <p className="muted text-sm">
              Every profile that has opened the AI nutritionist, most recent first. Sessions are
              counted when opened, so a session with no messages is one a user opened and left.
              Deleted conversations still count as usage.
            </p>
            {chatUsage.users.length === 0 ? (
              <EmptyState title="No one has opened AI chat yet." />
            ) : (
              <div className="table-wrap">
                <table className="table table-compact">
                  <thead>
                    <tr>
                      <th>User</th>
                      <th>Sessions</th>
                      <th>Messages</th>
                      <th>Active days</th>
                      <th>First used</th>
                      <th>Last used</th>
                    </tr>
                  </thead>
                  <tbody>
                    {chatUsage.users.map((user) => (
                      <tr key={user.profileId}>
                        <td>
                          <div className="font-semibold break-cell">
                            {user.email ?? "No email on profile"}
                          </div>
                          <div className="muted text-xs break-cell">{user.profileId}</div>
                          {user.authMethod ? (
                            <div className="muted text-xs">{user.authMethod}</div>
                          ) : null}
                        </td>
                        <td>
                          <div>{user.sessions}</div>
                          <div className="muted text-xs">{user.engagedSessions} used</div>
                        </td>
                        <td>
                          <div>{user.userMessages}</div>
                          <div className="muted text-xs">{user.assistantMessages} AI replies</div>
                        </td>
                        <td>{user.activeDays}</td>
                        <td className="muted text-xs">{formatDate(user.firstUsedAt)}</td>
                        <td className="muted text-xs">{formatDate(user.lastUsedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : null}

      {section === "models" ? (
        <section className="panel">
          <div className="section-head">
            <h2 className="text-xl font-bold">Vertex model configs</h2>
            <span className="muted text-sm">{filteredModels.length} shown</span>
          </div>
          <form className="toolbar toolbar-two" action={`/${project}/ai`}>
            <input name="section" type="hidden" value="models" />
            <label>
              <span className="metric-label">Search models</span>
              <input
                className="input"
                name="modelQuery"
                placeholder="Display name, model, or key"
                defaultValue={params.modelQuery ?? ""}
              />
            </label>
            <label>
              <span className="metric-label">Status</span>
              <select
                className="select"
                name="modelStatus"
                defaultValue={params.modelStatus ?? "all"}
              >
                <option value="all">All models</option>
                <option value="default">Default</option>
                <option value="enabled">Enabled</option>
                <option value="disabled">Disabled</option>
              </select>
            </label>
            <button className="button" type="submit">
              Filter
            </button>
          </form>
          <div className="table-wrap">
            <table className="table table-compact">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Status</th>
                  <th>Generation</th>
                  <th>Pricing</th>
                  <th>Updated</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredModels.map((model) => (
                  <tr key={model.key}>
                    <td>
                      <div className="font-semibold">{model.displayName}</div>
                      <div className="muted text-xs break-cell">{model.key}</div>
                      <div className="muted text-xs">
                        {model.platform} / {model.modelFamily} / {model.model}
                      </div>
                    </td>
                    <td>
                      <div className="inline-controls">
                        {model.isDefault ? <Badge>Default</Badge> : null}
                        <Badge tone={model.enabled ? "green" : "red"}>
                          {model.enabled ? "Enabled" : "Disabled"}
                        </Badge>
                      </div>
                      {model.fallbackKey ? (
                        <div className="muted mt-1 text-xs break-cell">
                          Fallback {model.fallbackKey}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <div>{model.maxOutputTokens} max tokens</div>
                      <div className="muted text-xs">
                        Temp {model.temperature} / Top P {model.topP}
                      </div>
                    </td>
                    <td>
                      <pre className="code-block max-h-[120px] overflow-auto">
                        {JSON.stringify(model.pricing, null, 2)}
                      </pre>
                    </td>
                    <td>
                      <div>{formatDate(model.updatedAt)}</div>
                      <div className="muted text-xs">{model.updatedBy ?? "unknown"}</div>
                    </td>
                    <td>
                      <details className="row-action-details">
                        <summary className="badge">Configure</summary>
                        <form action={updateModelAction} className="form-grid">
                          <input name="key" type="hidden" value={model.key} />
                          <input
                            name="idempotencyKey"
                            type="hidden"
                            value={createMutationKey(`model:${model.key}:update`)}
                          />
                          <label className="inline-controls text-sm">
                            <input name="enabled" type="checkbox" defaultChecked={model.enabled} />{" "}
                            Enabled
                          </label>
                          <div className="grid grid-cols-3 gap-2">
                            <input
                              className="input"
                              name="maxOutputTokens"
                              type="number"
                              min="256"
                              max="8192"
                              defaultValue={model.maxOutputTokens}
                              required
                              aria-label="Max output tokens"
                            />
                            <input
                              className="input"
                              name="temperature"
                              type="number"
                              min="0"
                              max="2"
                              step="0.01"
                              defaultValue={model.temperature}
                              required
                              aria-label="Temperature"
                            />
                            <input
                              className="input"
                              name="topP"
                              type="number"
                              min="0.01"
                              max="1"
                              step="0.01"
                              defaultValue={model.topP}
                              required
                              aria-label="Top P"
                            />
                          </div>
                          <input
                            className="input"
                            name="notes"
                            placeholder="Notes"
                            defaultValue={model.notes ?? ""}
                          />
                          <div className="mini-form">
                            <input
                              className="input"
                              name="reason"
                              placeholder="Reason for model config change"
                              minLength={8}
                              maxLength={500}
                              required
                            />
                            <button className="button button-secondary" type="submit">
                              Save
                            </button>
                          </div>
                        </form>
                        {!model.isDefault ? (
                          <form action={setDefaultModelAction} className="mini-form mt-2">
                            <input name="key" type="hidden" value={model.key} />
                            <input
                              name="idempotencyKey"
                              type="hidden"
                              value={createMutationKey(`model:${model.key}:default`)}
                            />
                            <input
                              className="input"
                              name="reason"
                              placeholder="Reason for switching default"
                              minLength={8}
                              maxLength={500}
                              required
                            />
                            <button className="button" type="submit">
                              Default
                            </button>
                          </form>
                        ) : null}
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filteredModels.length === 0 ? <EmptyState title="No models matched" /> : null}
          </div>
        </section>
      ) : null}

      {section === "models" ? (
        <section className="panel">
          <div className="section-head">
            <h2 className="text-xl font-bold">Scan analysis settings</h2>
          </div>
          <form action={updateAiScanConfigAction} className="form-grid mt-4">
            <input
              name="idempotencyKey"
              type="hidden"
              value={createMutationKey("ai-scan-config:update")}
            />
            <label>
              <span className="metric-label">
                Thinking budget
                <span className="muted text-xs ml-2">
                  Gemini 2.5 reasoning before answering a food scan. -1 = dynamic (model decides,
                  most accurate), 0 = off (fastest), positive = max thinking tokens. Applies to both
                  Gemini and Vertex scan providers within ~30 seconds of saving.
                </span>
              </span>
              <input
                className="input"
                name="thinkingBudget"
                type="number"
                min={-1}
                max={24576}
                step={1}
                defaultValue={scanConfig.thinkingBudget}
                required
              />
            </label>
            <input
              className="input"
              name="reason"
              placeholder="Reason for changing scan analysis settings"
              minLength={8}
              maxLength={500}
              required
            />
            <div className="inline-controls justify-between items-center">
              <button className="button" type="submit">
                Save settings
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {section === "chat" ? (
        <section className="panel">
          <div className="section-head">
            <h2 className="text-xl font-bold">AI Nutritionist Chat Settings</h2>
          </div>
          <form action={updateAiChatSettingsAction} className="form-grid mt-4">
            <input
              name="idempotencyKey"
              type="hidden"
              value={createMutationKey("ai-chat-settings:update")}
            />
            <label>
              <span className="metric-label">Max turns per session</span>
              <input
                className="input"
                name="maxTurnsPerSession"
                type="number"
                min={1}
                max={200}
                defaultValue={settings.maxTurnsPerSession}
                required
              />
            </label>
            <label>
              <span className="metric-label">
                Welcome message prompt <span className="muted text-xs">(no longer used)</span>
                <span className="muted text-xs ml-2">
                  The session greeting is now built from the user&apos;s own logged data instead of
                  being generated, so opening a chat costs no AI tokens. This field is kept so
                  existing saved values are not lost, but editing it has no effect.
                </span>
              </span>
              <textarea
                className="textarea"
                name="welcomeMessagePrompt"
                minLength={1}
                maxLength={500}
                defaultValue={settings.welcomeMessagePrompt}
                required
              />
            </label>
            <label>
              <span className="metric-label">
                Free max sessions per day
                <span className="muted text-xs ml-2">
                  Daily chat session allowance for free users.
                </span>
              </span>
              <input
                className="input"
                name="freeMaxSessionsPerDay"
                type="number"
                min={1}
                max={100}
                defaultValue={settings.freeMaxSessionsPerDay}
                required
              />
            </label>
            <label>
              <span className="metric-label">
                Premium max sessions per day
                <span className="muted text-xs ml-2">
                  Daily chat session allowance for Premium users.
                </span>
              </span>
              <input
                className="input"
                name="premiumMaxSessionsPerDay"
                type="number"
                min={1}
                max={1000}
                defaultValue={settings.premiumMaxSessionsPerDay}
                required
              />
            </label>
            <div>
              <label className="inline-controls">
                <input
                  name="memorySavingEnabled"
                  type="checkbox"
                  defaultChecked={settings.memorySavingEnabled}
                />
                Save user preferences to memory
              </label>
              <p className="muted text-xs mt-2">
                Lets chat remember diet, foods to avoid and goals, and ask before saving an allergy.
                Only affects app versions with the memory screen (1.0.3 and later). Turning it off
                stops new saving from chat; details already saved are kept and still used.
              </p>
            </div>
            <input
              className="input"
              name="reason"
              placeholder="Reason for changing chat settings"
              minLength={8}
              maxLength={500}
              required
            />
            <div className="inline-controls justify-between items-center">
              <button className="button" type="submit">
                Save settings
              </button>
              <span className="muted text-xs">
                Updated {formatDate(settings.updatedAt)}
                {settings.updatedBy ? ` by ${settings.updatedBy}` : ""}
              </span>
            </div>
          </form>
        </section>
      ) : null}

      {section === "prompts" ? (
        <section className="grid prompt-workspace">
          <div className="panel">
            <div className="section-head">
              <h2 className="text-xl font-bold">Prompt versions</h2>
              <span className="muted text-sm">{filteredPrompts.length} shown</span>
            </div>
            <form className="toolbar toolbar-two" action={`/${project}/ai`}>
              <input name="section" type="hidden" value="prompts" />
              <label>
                <span className="metric-label">Search prompts</span>
                <input
                  className="input"
                  name="promptQuery"
                  placeholder="Key, version, title, or body"
                  defaultValue={params.promptQuery ?? ""}
                />
              </label>
              <label>
                <span className="metric-label">Status</span>
                <select
                  className="select"
                  name="promptStatus"
                  defaultValue={params.promptStatus ?? "all"}
                >
                  <option value="all">All prompts</option>
                  <option value="active">Active</option>
                  <option value="draft">Draft</option>
                  <option value="published">Published</option>
                  <option value="archived">Archived</option>
                </select>
              </label>
              <button className="button" type="submit">
                Filter
              </button>
            </form>
            <div className="table-wrap">
              <table className="table table-compact">
                <thead>
                  <tr>
                    <th>Prompt</th>
                    <th>Status</th>
                    <th>Updated</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPrompts.map((prompt) => (
                    <tr key={prompt.id}>
                      <td>
                        <div className="font-semibold">{prompt.title}</div>
                        <div className="muted text-xs break-cell">{prompt.key}</div>
                        <div className="muted text-xs">{prompt.version}</div>
                      </td>
                      <td>{prompt.isActive ? <Badge>Active</Badge> : prompt.status}</td>
                      <td>
                        <div>{formatDate(prompt.updatedAt)}</div>
                        <div className="muted text-xs">{prompt.updatedBy ?? "unknown"}</div>
                      </td>
                      <td>
                        <div className="inline-controls">
                          <details className="row-action-details">
                            <summary className="badge">Edit</summary>
                            <form action={updatePromptAction} className="mini-form">
                              <input name="id" type="hidden" value={prompt.id} />
                              <input
                                name="idempotencyKey"
                                type="hidden"
                                value={createMutationKey(`prompt:${prompt.id}:update`)}
                              />
                              <p className="muted text-xs mb-1 font-semibold">{prompt.title}</p>
                              <textarea
                                className="textarea"
                                name="body"
                                defaultValue={prompt.body}
                                minLength={100}
                                maxLength={20000}
                                required
                                rows={10}
                              />
                              <input
                                className="input"
                                name="reason"
                                placeholder="Reason for change"
                                minLength={8}
                                maxLength={500}
                                required
                              />
                              <button className="button" type="submit">
                                Save & Activate
                              </button>
                            </form>
                          </details>
                          {!prompt.isActive ? (
                            <details className="row-action-details">
                              <summary className="badge">Activate</summary>
                              <form action={activatePromptAction} className="mini-form">
                                <input name="id" type="hidden" value={prompt.id} />
                                <input
                                  name="idempotencyKey"
                                  type="hidden"
                                  value={createMutationKey(`prompt:${prompt.id}:activate`)}
                                />
                                <input
                                  className="input"
                                  name="reason"
                                  placeholder="Activation reason"
                                  minLength={8}
                                  maxLength={500}
                                  required
                                />
                                <button className="button" type="submit">
                                  Activate
                                </button>
                              </form>
                            </details>
                          ) : (
                            <Badge>Current</Badge>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {filteredPrompts.length === 0 ? <EmptyState title="No prompts matched" /> : null}
            </div>
          </div>

          <div className="grid gap-4">
            <div className="panel">
              <h2 className="text-xl font-bold">Create prompt draft</h2>
              <form action={createPromptAction} className="form-grid mt-4">
                <input
                  name="idempotencyKey"
                  type="hidden"
                  value={createMutationKey("prompt:create")}
                />
                <input
                  className="input"
                  name="key"
                  placeholder="Prompt key"
                  list="prompt-key-options"
                  defaultValue="food_photo"
                  required
                />
                <datalist id="prompt-key-options">
                  <option value="food_photo" />
                  <option value="food_photo_IN" />
                  <option value="food_photo_GLOBAL" />
                  <option value="food_text" />
                  <option value="nutritionist_prompt" />
                  <option value="website_reference_content" />
                </datalist>
                <input
                  className="input"
                  name="version"
                  placeholder="food_photo_v6"
                  minLength={3}
                  maxLength={80}
                  required
                />
                <input
                  className="input"
                  name="title"
                  placeholder="Prompt title"
                  minLength={3}
                  maxLength={160}
                  required
                />
                <textarea
                  className="textarea"
                  name="body"
                  placeholder="Prompt body. Include {{USER_HINT_BLOCK}} where the user food note should be inserted. For food_text, use {{MEAL_DESCRIPTION_BLOCK}} for the described meal. For nutritionist_prompt, use {{CONTEXT_JSON}} to inject user context."
                  minLength={100}
                  maxLength={20000}
                  required
                />
                <input
                  className="input"
                  name="reason"
                  placeholder="Reason for creating this prompt"
                  minLength={8}
                  maxLength={500}
                  required
                />
                <button className="button" type="submit">
                  Create draft
                </button>
              </form>
            </div>
          </div>
        </section>
      ) : null}
    </AdminShell>
  );
}

function filterModels(models: AiModel[], params: AiSearchParams) {
  const query = params.modelQuery?.trim().toLowerCase();
  return models.filter((model) => {
    const matchesQuery =
      !query ||
      model.key.toLowerCase().includes(query) ||
      model.model.toLowerCase().includes(query) ||
      model.displayName.toLowerCase().includes(query);
    const matchesStatus =
      !params.modelStatus ||
      params.modelStatus === "all" ||
      (params.modelStatus === "default" && model.isDefault) ||
      (params.modelStatus === "enabled" && model.enabled) ||
      (params.modelStatus === "disabled" && !model.enabled);
    return matchesQuery && matchesStatus;
  });
}

function filterPrompts(prompts: AiPrompt[], params: AiSearchParams) {
  const query = params.promptQuery?.trim().toLowerCase();
  return prompts.filter((prompt) => {
    const matchesQuery =
      !query ||
      prompt.key.toLowerCase().includes(query) ||
      prompt.version.toLowerCase().includes(query) ||
      prompt.title.toLowerCase().includes(query) ||
      prompt.body.toLowerCase().includes(query);
    const matchesStatus =
      !params.promptStatus ||
      params.promptStatus === "all" ||
      (params.promptStatus === "active" && prompt.isActive) ||
      prompt.status === params.promptStatus;
    return matchesQuery && matchesStatus;
  });
}
