const examples = {
  discover: {
    input: { repo: "atlas", mission: "discover", label: "help wanted" },
    findings: [
      ["Scout", "3 unassigned issues shortlisted."],
      ["Top pick", "#42 · Retry after timeout · 8 upvotes"],
      ["Overlap", "PR #58 references this issue."],
    ],
    next: "Read PR #58 and check with its author before starting a second fix.",
  },
  plan: {
    input: { repo: "atlas", mission: "plan", id: 42, directory: "lib/http" },
    findings: [
      ["Triage", "#42 is open and unassigned."],
      ["Discussion", "Maintainer requests a reproduction."],
      ["Tests", "Found lib/http/retry.test.ts."],
    ],
    next: "Reproduce the timeout in a failing test and share it with the author of PR #58.",
  },
  review: {
    input: { repo: "atlas", mission: "review", id: 58 },
    findings: [
      ["Reviewer", "3 files changed at 98ac2df."],
      ["Policy", "Regression tests required."],
      ["CI", "Run #814 failed at the retry test."],
    ],
    next: "Reproduce the failed test at 98ac2df and compare the result with the base branch.",
  },
  prepare: {
    input: { repo: "atlas", mission: "prepare" },
    findings: [
      ["Readiness", "On branch fix/retry-timeout."],
      ["Git", "1 uncommitted test file."],
      ["Policy", "PR template requests test results."],
    ],
    next: "Review the test file, run the suite, and push your branch before requesting a draft preview.",
  },
};

const missions = document.querySelectorAll("[data-mission]");
function showExample(button) {
  const { input, findings, next } = examples[button.dataset.mission];
  for (const choice of missions) choice.setAttribute("aria-pressed", String(choice === button));
  document.querySelector("#request").textContent = JSON.stringify(input, null, 1).replace(/\n/g, " ");
  const list = document.querySelector("#findings");
  list.replaceChildren();
  for (const [role, detail] of findings) {
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = role;
    description.textContent = detail;
    list.append(term, description);
  }
  document.querySelector("#recommendation").textContent = next;
}
for (const button of missions) button.addEventListener("click", () => showExample(button));
showExample(missions[0]);

const clients = document.querySelectorAll("[data-client]");
const connection = document.querySelector("#connect");
const commands = {
  codex: connection.textContent,
  other: JSON.stringify(
    {
      mcpServers: {
        patchloom: {
          command: "npx",
          args: ["-y", "patchloom-mcp"],
          env: { PATCHLOOM_WORKSPACE: "/path/to/OSS" },
        },
      },
    },
    null,
    2,
  ),
};
for (const button of clients)
  button.addEventListener("click", () => {
    connection.textContent = commands[button.dataset.client];
    document.querySelector('[data-copy="connect"] span').textContent = "Copy";
    for (const choice of clients) choice.setAttribute("aria-pressed", String(choice === button));
  });

for (const button of document.querySelectorAll("[data-copy]")) {
  let timer;
  button.addEventListener("click", async () => {
    const code = document.getElementById(button.dataset.copy);
    const label = button.querySelector("span");
    const notice = document.querySelector("#notice");
    try {
      await navigator.clipboard.writeText(code.textContent);
      label.textContent = "Copied";
      notice.textContent = "Copied to clipboard.";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      label.textContent = "Selected";
      notice.textContent = "Copy the selected text manually.";
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      label.textContent = "Copy";
      notice.textContent = "";
    }, 2000);
  });
}

const menu = document.querySelector("#menu");
const nav = document.querySelector("#navigation");
function setOpen(open) {
  menu.setAttribute("aria-expanded", String(open));
  nav.classList.toggle("open", open);
}
menu.addEventListener("click", () => setOpen(!nav.classList.contains("open")));
document.addEventListener("click", (event) => {
  if (!menu.contains(event.target)) setOpen(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && nav.classList.contains("open")) {
    setOpen(false);
    menu.focus();
  }
});
function revealTarget() {
  if (location.hash === "#prompts") document.querySelector("#prompts").open = true;
}
window.addEventListener("hashchange", revealTarget);
document.querySelector('a[href="#prompts"]').addEventListener("click", () => {
  document.querySelector("#prompts").open = true;
});
revealTarget();
