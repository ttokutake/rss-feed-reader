import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { beforeEach, expect, test, vi } from "vitest";
import { checkDeploy, type WorkflowRun } from "./check-main.ts";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));
vi.mock("node:fs", () => ({ lstatSync: vi.fn() }));
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn() }));

const gh = vi.mocked(execFileSync);
const stat = vi.mocked(lstatSync, { partial: true });
const repo = "ttokutake/rss-feed-reader";
const sha = "a".repeat(40);
const env = {
  GITHUB_REPOSITORY: repo,
  GITHUB_REPOSITORY_ID: "1488747351",
  GITHUB_EVENT_NAME: "push",
  GITHUB_REF: "refs/heads/main",
  GITHUB_REF_PROTECTED: "true",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SHA: sha,
  GITHUB_WORKFLOW_SHA: sha,
  GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/ci.yml@refs/heads/main`,
};
const success: WorkflowRun = {
  name: "Push on main",
  path: "dynamic/github-code-scanning/codeql",
  head_sha: sha,
  head_branch: "main",
  event: "dynamic",
  run_attempt: 1,
  status: "completed",
  conclusion: "success",
};
const runs = (...records: WorkflowRun[]) =>
  JSON.stringify({ total_count: records.length, workflow_runs: records });
beforeEach(() => {
  vi.resetAllMocks();
  stat.mockReturnValue({ isFile: () => true, size: 1 });
});

test("保護された main の初回 push と同じワークフローに限定する", async () => {
  for (const key of Object.keys(env))
    await expect(
      checkDeploy("codeql", { ...env, [key]: "other" }),
    ).rejects.toThrow("実行条件");
  await expect(
    checkDeploy("preflight", { ...env, GITHUB_RUN_ATTEMPT: "2" }),
  ).rejects.toThrow("実行条件");
  await expect(checkDeploy("unknown", env)).rejects.toThrow("不明");
  expect(gh).not.toHaveBeenCalled();
});

test("未開始・実行中は待ち、対象の CodeQL 成功で終了する", async () => {
  gh.mockReturnValueOnce(runs({ ...success, name: "PR" }))
    .mockReturnValueOnce(
      runs({ ...success, status: "in_progress", conclusion: null }),
    )
    .mockReturnValueOnce(runs(success));
  await checkDeploy("codeql", env);
  expect(vi.mocked(sleep).mock.calls).toEqual([[10000], [10000]]);
  expect(gh).toHaveBeenCalledWith(
    "gh",
    [
      "api",
      `repos/${repo}/actions/runs?branch=main&event=dynamic&head_sha=${sha}`,
    ],
    expect.anything(),
  );
});

test("CodeQL が未検出なら60回で停止する", async () => {
  gh.mockReturnValue(runs());
  await expect(checkDeploy("codeql", env)).rejects.toThrow("待機時間");
  expect(gh).toHaveBeenCalledTimes(60);
  expect(sleep).toHaveBeenCalledTimes(59);
});

test("CodeQL の重複・不一致・失敗・不完全な一覧は待たずに拒否する", async () => {
  for (const body of [
    runs(success, success),
    runs({ ...success, head_sha: "b".repeat(40) }),
    runs({ ...success, head_branch: "other" }),
    runs({ ...success, event: "pull_request" }),
    runs({ ...success, run_attempt: 2 }),
    runs({ ...success, conclusion: "failure" }),
    runs({ ...success, status: "queued" }),
    JSON.stringify({ total_count: 2, workflow_runs: [success] }),
  ]) {
    gh.mockReturnValueOnce(body);
    await expect(checkDeploy("codeql", env)).rejects.toThrow();
  }
  expect(sleep).not.toHaveBeenCalled();
});

test("配信物の欠落・空ファイル・ディレクトリを拒否する", async () => {
  for (const file of [
    undefined,
    { isFile: () => true, size: 0 },
    { isFile: () => false, size: 1 },
  ]) {
    stat.mockReturnValueOnce(file);
    await expect(checkDeploy("preflight", env)).rejects.toThrow("配信ファイル");
  }
  expect(gh).not.toHaveBeenCalled();
});

test("Workers Builds の重複と main 更新は配信前に拒否する", async () => {
  gh.mockReturnValueOnce('{"total_count":1}');
  await expect(checkDeploy("preflight", env)).rejects.toThrow("Workers Builds");
  gh.mockReturnValueOnce('{"total_count":0}').mockReturnValueOnce(
    '{"sha":"other"}',
  );
  await expect(checkDeploy("preflight", env)).rejects.toThrow("先頭");
});

test("3つの成果物と Workers Builds を確認し、最後に main の SHA を照合する", async () => {
  const id = "a".repeat(64);
  gh.mockReturnValueOnce('{"total_count":0}').mockReturnValueOnce(
    JSON.stringify({ sha: id }),
  );
  await checkDeploy("preflight", {
    ...env,
    GITHUB_SHA: id,
    GITHUB_WORKFLOW_SHA: id,
  });
  expect(stat.mock.calls.map(([file]) => file)).toEqual([
    "site/dist/index.html",
    "site/worker/worker.js",
    "site/wrangler.jsonc",
  ]);
  expect(gh.mock.calls.map(([, args]) => args)).toEqual([
    ["api", `repos/${repo}/commits/${id}/check-runs?app_id=85455&filter=all`],
    ["api", `repos/${repo}/commits/main`],
  ]);
});

test("gh の失敗や不正な JSON は内容を出さずに停止する", async () => {
  gh.mockImplementationOnce(() => {
    throw new Error("非公開の応答");
  }).mockReturnValueOnce("非公開の応答");
  for (const phase of ["codeql", "preflight"])
    await expect(checkDeploy(phase, env)).rejects.toThrow(
      /^GitHub の応答を確認できません$/,
    );
});
