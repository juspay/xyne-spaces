// Headless entry points:
//   tsx src/cli.ts reindex <userId>            rebuild Vespa from the files on disk
//   tsx src/cli.ts add <userId> <file...>      add sources without the UI
//   tsx src/cli.ts build <userId> [n]          compile the n oldest sources not compiled yet (all if omitted)
//   tsx src/cli.ts import-spaces <userId> <channelId> [limit]   one source per recent thread
//   tsx src/cli.ts derive <userId>             rebuild generated sections (Tracks, Logbook, Timeline)
//   tsx src/cli.ts check <userId>              validate every page (what the build checks)
//   tsx src/cli.ts find|search <userId> <text> the agent's find_page / search_pages tools
//   tsx src/cli.ts set-summary <userId> <sourceId> <title> <summary> [identifier...]
import { readFileSync } from "node:fs";
import { CONFIG } from "./config.js";
import { basename } from "node:path";
import { compileSource, reindexBrain, type CompileEvent } from "./compile.js";
import { deriveAll } from "./derive.js";
import { scanWiki } from "./pages.js";
import { addSource, listSources, sourceTime, updateMeta } from "./sources.js";
import { findPagesByName, searchPages } from "./vespa.js";
import { assertUserId } from "./store.js";

const [cmd, user, ...rest] = process.argv.slice(2);

function print(e: CompileEvent): void {
  if (e.kind === "tool") console.log(`  · ${e.summary}`);
  else if (e.kind === "status") console.log(`» ${e.text}`);
  else if (e.kind === "result") console.log(`  = ${e.isError ? "error" : "done"}${e.costUsd ? ` ($${e.costUsd.toFixed(2)})` : ""}`);
}

async function main(): Promise<void> {
  if (cmd === "transcripts-plan" || cmd === "import-transcripts") {
    // Transcript brains: one per participant, user id tx-<spacesUserId>. Takes export folders, not a user.
    const dirs = [user, ...rest].filter((x): x is string => !!x);
    if (!dirs.length) throw new Error(`usage: cli.ts ${cmd} <exportDir> [exportDir...]`);
    const { transcriptPlan, importTranscripts } = await import("./connectors/transcripts.js");
    const plan = transcriptPlan(dirs);
    const { writeFileSync, mkdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    mkdirSync(CONFIG.root, { recursive: true });
    writeFileSync(join(CONFIG.root, "..", "people-plan.json"), JSON.stringify(plan, null, 2));
    console.log(`${plan.calls} calls → ${plan.brains} brains, ${plan.pairs} call copies; ${plan.merges.length} account merges; speakers ${JSON.stringify(plan.speakerStats)}`);
    if (cmd === "transcripts-plan") return;
    const r = await importTranscripts(dirs, (t) => console.log(`  ${t}`));
    writeFileSync(join(CONFIG.root, "..", "import-manifest.json"), JSON.stringify(r, null, 2));
    console.log(`${r.calls} calls into ${r.brains} brains: ${r.added} added, ${r.unchanged} unchanged (manifest: import-manifest.json)`);
    return;
  }
  if (!cmd || !user) {
    console.error("usage: cli.ts <reindex|add|build|import-spaces|derive> <userId> [args...]");
    process.exit(2);
  }
  const userId = assertUserId(user);
  if (cmd === "reindex") {
    console.log(await reindexBrain(userId, print));
  } else if (cmd === "import-spaces") {
    const [channelId, limit] = rest;
    if (!channelId) throw new Error("usage: cli.ts import-spaces <userId> <channelId> [limit]");
    const n = limit === "all" || limit === "0" ? 0 : Number(limit) || 20;
    const { importSpacesChannel } = await import("./connectors/spaces.js");
    const r = await importSpacesChannel(userId, channelId, n, (t) => console.log(`  ${new Date().toISOString().slice(11, 19)} ${t}`));
    console.log({ ...r, skipped: r.skipped.length, failed: r.failed });
  } else if (cmd === "check") {
    const { pages, errors } = scanWiki(userId);
    console.log(`${pages.size} page(s), ${errors.size} with problems`);
    for (const [path, errs] of errors) console.log(`${path}\n${errs.map((e) => `  - ${e}`).join("\n")}`);
  } else if (cmd === "find" || cmd === "search") {
    const text = rest.join(" ");
    const hits = cmd === "find" ? await findPagesByName(userId, text) : await searchPages(userId, text, 8);
    for (const h of hits) console.log(`- ${h.docId} (${h.pageType}/${h.kind}): ${h.title} — ${h.oneLiner}`);
    if (!hits.length) console.log("No matching pages.");
  } else if (cmd === "set-summary") {
    const [sourceId, title, summary, ...identifiers] = rest;
    await updateMeta(userId, sourceId!, { title: title!, summary: summary!, ...(identifiers.length ? { identifiers } : {}) });
    console.log(`Saved title and summary for ${sourceId}.`);
  } else if (cmd === "people") {
    const { runPeopleJob } = await import("./people.js");
    console.log(await runPeopleJob(userId, print));
  } else if (cmd === "people-list") {
    const { accumulatePeople, MIN_SOURCES } = await import("./people.js");
    const all = [...accumulatePeople(userId).values()].sort((a, b) => b.sources.size - a.sources.size);
    console.log(`${all.length} people, ${all.filter((p) => p.sources.size >= MIN_SOURCES).length} with ${MIN_SOURCES}+ sources`);
    for (const p of all.slice(0, Number(rest[0]) || 25)) console.log(`${String(p.sources.size).padStart(5)} sources ${String(p.notes.length).padStart(3)} notes  ${p.name}`);
  } else if (cmd === "note-person") {
    const { notePerson } = await import("./people.js");
    const [sourceId, span, date, name, ...text] = rest;
    console.log(notePerson(userId, { sourceId: sourceId!, span: span!, date: date!, name: name!, text: text.join(" ") }));
  } else if (cmd === "reconcile") {
    const { analyze, readProposals } = await import("./reconcile.js");
    const added = analyze(userId);
    console.log(`${added.length} new proposal(s)`);
    for (const p of readProposals(userId)) console.log(`${p.id} [${p.status}] ${p.kind}: ${p.reason}`);
  } else if (cmd === "apply") {
    const { applyProposal, setProposalStatus } = await import("./reconcile.js");
    setProposalStatus(userId, rest[0]!, "approved");
    const r = await applyProposal(userId, rest[0]!, print);
    setProposalStatus(userId, rest[0]!, r.ok ? "applied" : "failed", r.error);
    console.log(r);
  } else if (cmd === "commit") {
    const { commitBrain } = await import("./git.js");
    console.log(commitBrain(userId, rest.join(" ") || "manual commit"));
  } else if (cmd === "import-spaces-threads") {
    const { importSpacesThreads } = await import("./connectors/spaces.js");
    const [channelId, ...ids] = rest;
    console.log(await importSpacesThreads(userId, channelId!, ids, (t) => console.log(`  ${t}`)));
  } else if (cmd === "import-calls") {
    // Adds the sources only; queue them with POST /api/build so the running server compiles them.
    const { importCallExport } = await import("./connectors/calls.js");
    if (!rest[0]) throw new Error("usage: cli.ts import-calls <userId> <exportDir>");
    const r = await importCallExport(userId, rest[0], (t) => console.log(`  ${t}`));
    console.log(JSON.stringify({ ...r, sourceIds: undefined }));
    console.log(`sourceIds: ${r.sourceIds.join(" ")}`);
  } else if (cmd === "derive") {
    console.log("changed:", deriveAll(userId));
  } else if (cmd === "add") {
    for (const file of rest) console.log(await addSource(userId, basename(file), readFileSync(file)));
  } else if (cmd === "build") {
    const pending = listSources(userId)
      .filter((s) => s.state.status !== "compiled" && s.connector !== "spaces-profile")
      .sort((a, b) => sourceTime(a).localeCompare(sourceTime(b)))
      .slice(0, Number(rest[0]) || undefined);
    for (const s of pending) {
      const r = await compileSource(userId, s.sourceId, print);
      console.log(`${s.sourceId}: ${r.ok ? "ok" : `failed: ${r.error}`}`, { created: r.created, updated: r.updated, warnings: r.warnings });
    }
  } else {
    console.error(`unknown command ${cmd}`);
    process.exit(2);
  }
}

await main();
