// An interpretation's "Written by" line names the model's company by its official name and the model, then the
// provider the model came through by its company's name or the display name it registered with Pi. A provider id, such
// as a subscription's "claude-sub", is a machine name and never reaches the record a person reads, even when no
// company is known.
import assert from "node:assert/strict";
import { test } from "node:test";
import { writtenBy } from "../../extensions/decisions.ts";

const by = (
  /** @type {string} */ provider,
  /** @type {string} */ id,
  /** @type {string | undefined} */ registered = undefined,
) =>
  writtenBy({
    model: { provider, id },
    modelRegistry: { getRegisteredProviderConfig: () => (registered === undefined ? undefined : { name: registered }) },
  });

test("a model served through a subscription is named by its company and model, never by the provider id", () => {
  assert.equal(by("claude-sub", "claude-example"), "Anthropic claude-example");
});

test("a provider that registered a name with Pi is named through that name", () => {
  assert.equal(
    by("example-router", "claude-example", "Example Router Inc."),
    "Anthropic claude-example through Example Router Inc.",
  );
});

test("a provider whose id names a known company is named through that company, by its official name", () => {
  assert.equal(by("google-plan", "claude-example"), "Anthropic claude-example through Google");
  assert.equal(by("google-plan", "claude-example", "Google Plan"), "Anthropic claude-example through Google");
});

test("the model's own company is not named again as the provider", () => {
  assert.equal(by("anthropic", "claude-example", "Anthropic"), "Anthropic claude-example");
  assert.equal(by("openai", "gpt-example"), "OpenAI gpt-example");
  // A model whose name names no company takes its provider's company, once.
  assert.equal(by("anthropic", "example-model"), "Anthropic example-model");
});

test("with no company known for the model or the provider, the model is named alone, never with the provider id", () => {
  assert.equal(by("github-copilot", "mistral-large"), "mistral-large");
  assert.equal(by("my-sub", "example-model-9"), "example-model-9");
  assert.equal(by("my-sub", "example-model-9", "  "), "example-model-9");
  assert.equal(writtenBy({ model: { provider: "my-sub", id: "example-model-9" } }), "example-model-9");
});

test("a Z.ai (GLM) model is named with Z.ai, even through a generic or local provider", () => {
  assert.equal(by("my-sub", "glm-5"), "Z.ai glm-5");
  assert.equal(by("omlx", "GLM-5.3-Flash-oQ4e-mtp"), "Z.ai GLM-5.3-Flash-oQ4e-mtp");
});

test("with no company known for the model, a provider's registered name follows the model", () => {
  assert.equal(by("acme-router", "route-7", "Acme Router"), "route-7 through Acme Router");
});

test("a known model through a provider with no name is its company and model only", () => {
  assert.equal(by("github-copilot", "claude-example"), "Anthropic claude-example");
});

test("a registry that throws counts as no registered name", () => {
  const thrown = writtenBy({
    model: { provider: "my-sub", id: "example-model-9" },
    modelRegistry: {
      getRegisteredProviderConfig: () => {
        throw new Error("no registry");
      },
    },
  });
  assert.equal(thrown, "example-model-9");
});

test("with no model known, it is an agent", () => {
  assert.equal(writtenBy({}), "an agent");
});
