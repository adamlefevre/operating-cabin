import assert from "node:assert/strict";
import { test } from "node:test";
import { decideCommand, decideEdit, decideRead } from "../src/core/policy.ts";

const blocked = [
  "git push origin main",
  "git push origin HEAD:main",
  "git -C sub push origin refs/heads/master",
  "npm test && git push -u origin main",
  "git push --force origin topic",
  "git push --force-with-lease",
  "git push -uf origin topic",
  "git push origin +topic",
  "git commit --no-verify -m x",
  "cat .env",
  'cat ".env"',
  "cat .env*",
  "grep KEY config/.env.local",
  "cat ~/.ssh/config",
  "base64 < server.key",
];
for (const command of blocked) {
  test(`blocks: ${command}`, () => assert.equal(decideCommand(command).type, "denied"));
}

const asks = [
  "ls",
  "git push origin topic",
  "git push origin fix-main-menu",
  'git commit -m "push to main"',
  "cat .env.example",
  "jq .key data.json",
  "rm -rf dist",
];
for (const command of asks) {
  test(`asks: ${command}`, () => assert.equal(decideCommand(command).type, "user-approval"));
}

test("reads run freely, edits ask, and secret files are blocked for both", () => {
  assert.equal(decideRead("src/a.ts").type, "approved");
  assert.equal(decideEdit("src/a.ts").type, "user-approval");
  for (const path of [".env", "a/.ENV", ".dev.vars", "id_ed25519"]) {
    assert.equal(decideRead(path).type, "denied", path);
    assert.equal(decideEdit(path).type, "denied", path);
  }
});
