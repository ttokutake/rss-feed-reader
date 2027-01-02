import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

export type WorkflowRun = {
  path: string;
  name: string;
  head_sha: string;
  head_branch: string;
  event: string;
  run_attempt: number;
  status: string;
  conclusion: string | null;
};

function api<T>(path: string): T {
  try {
    return JSON.parse(
      execFileSync("gh", ["api", path], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  } catch {
    // gh の標準エラーや応答の内容はログに含めない。
    throw new Error("GitHub の応答を確認できません");
  }
}

async function waitForCodeQL(repo: string, sha: string) {
  const path = `${repo}/actions/runs?branch=main&event=dynamic&head_sha=${sha}`;
  for (let attempt = 1; attempt <= 60; attempt++) {
    const { total_count, workflow_runs } = api<{
      total_count: number;
      workflow_runs: WorkflowRun[];
    }>(path);
    if (!Array.isArray(workflow_runs) || workflow_runs.length !== total_count)
      throw new Error("実行一覧が不完全です");
    const matches = workflow_runs.filter(
      (run) =>
        run.path === "dynamic/github-code-scanning/codeql" &&
        run.name === "Push on main",
    );
    if (matches.length > 1) throw new Error("CodeQL の実行が複数あります");
    const [run] = matches;
    if (run) {
      if (
        run.head_sha !== sha ||
        run.head_branch !== "main" ||
        run.event !== "dynamic" ||
        run.run_attempt !== 1
      )
        throw new Error("CodeQL の実行条件が一致しません");
      if (run.status === "completed" && run.conclusion === "success") return;
      if (run.conclusion !== null || run.status === "completed")
        throw new Error("CodeQL が正常に完了していません");
    }
    if (attempt < 60) await sleep(10_000);
  }
  throw new Error("CodeQL の待機時間を超えました");
}

export async function checkDeploy(phase: string, env: NodeJS.ProcessEnv) {
  const sha = env.GITHUB_SHA ?? "";
  const repo = "ttokutake/rss-feed-reader";
  if (
    env.GITHUB_REPOSITORY !== repo ||
    env.GITHUB_REPOSITORY_ID !== "1488747351" ||
    env.GITHUB_EVENT_NAME !== "push" ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_REF_PROTECTED !== "true" ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha) ||
    env.GITHUB_WORKFLOW_SHA !== sha ||
    env.GITHUB_WORKFLOW_REF !==
      `${repo}/.github/workflows/ci.yml@refs/heads/main`
  )
    throw new Error("本番配信の実行条件が一致しません");

  if (phase === "codeql") return waitForCodeQL(`repos/${repo}`, sha);
  if (phase !== "preflight") throw new Error("不明な検査です");

  for (const file of [
    "dist/index.html",
    "worker/worker.js",
    "wrangler.jsonc",
  ]) {
    const stat = lstatSync(`site/${file}`, { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size)
      throw new Error(`配信ファイルを確認できません: ${file}`);
  }
  // 検査中の main 更新も検出できるよう、先頭コミットの確認を最後に行う。
  const commits = `repos/${repo}/commits`;
  if (
    api<{ total_count: number }>(
      `${commits}/${sha}/check-runs?app_id=85455&filter=all`,
    ).total_count !== 0
  )
    throw new Error("Workers Builds との重複を否定できません");
  if (api<{ sha: string }>(`${commits}/main`).sha !== sha)
    throw new Error("main の先頭が変わりました");
}

if (import.meta.main) await checkDeploy(process.argv[2], process.env);
