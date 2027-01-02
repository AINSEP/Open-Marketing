import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConsentWording, FormPublication } from "../index.js";
import { body, context, createFixture, publication } from "./fixtures.js";
import type { Fixture } from "./fixtures.js";

const phone = "+12025550123";
const emailConsent = { ...publication().consent[0], target: "email" };
const smsWording = "Send me product updates by SMS";
const smsConsent: ConsentWording = {
  ...emailConsent,
  fieldId: "sms",
  purpose: "marketing_sms",
  target: "sms",
  wording: smsWording,
  wordingDigest: createHash("sha256").update(smsWording).digest("hex"),
};
const hosted: FormPublication = {
  ...publication(),
  fields: [
    ...publication().fields,
    { id: "callback_number", label: "Phone", type: "phone", required: false },
    { id: "sms", label: "SMS updates", type: "checkbox", required: false },
  ],
  consent: [emailConsent, smsConsent, publication().consent[1]],
};
const identifiers = { email: body.email, callback_number: phone };

describe("hosted form consent", () => {
  let fixture: Fixture;
  beforeEach(async () => {
    fixture = createFixture({ kind: "memory" });
    expect(await fixture.service().publish({ context, publication: hosted })).toMatchObject({ ok: true });
  });
  afterEach(() => fixture.close());

  function submit(required: { attemptId: string; body: unknown }, optional?: { visitToken: string }) {
    return fixture.service().submitPublic({
      context, slug: hosted.slug, publicationId: hosted.publicationId, ...required, ...optional,
    });
  }

  async function accept(required: { attemptId: string; body: unknown }, optional?: { visitToken: string }) {
    const submitted = await submit(required, optional);
    if (!submitted.ok || submitted.value.status !== "accepted") throw new Error("Expected a new hosted submission");
    const { receipt } = submitted.value;
    expect(await fixture.worker({ receipt })).toMatchObject({ ok: true });
    const capture = fixture.captures().find(item => item.submissionId === receipt.submissionId);
    if (!capture) throw new Error("Expected the acceptance handoff");
    return { receipt, capture };
  }

  it("renders independent optional checkboxes with their channel wording", async () => {
    const rendered = await fixture.service().renderHostedForm({ context, slug: hosted.slug });
    if (!rendered.ok) throw new Error("Expected the hosted form");
    const { html } = rendered.value;
    for (const consent of [emailConsent, smsConsent]) {
      const control = html.match(new RegExp('<input\\b(?=[^>]*\\btype="checkbox")(?=[^>]*\\bname="' + consent.fieldId + '")[^>]*>'));
      expect(control?.[0]).toBeDefined();
      expect(control?.[0]).not.toMatch(/\s(?:required|checked)(?=[\s=>])/i);
      expect(html).toContain(consent.wording);
    }
  });

  it("safely handles a custom email checkbox name at publication and submission", async () => {
    const service = fixture.service();
    const aliased: FormPublication = {
      ...hosted,
      version: 2,
      publicationId: "aliased-checkbox",
      fields: hosted.fields.map(field => field.id === emailConsent.fieldId ? { ...field, name: "email_opt_in" } : field),
    };
    const published = await service.publish({ context, publication: aliased });
    expect(published).toMatchObject({ ok: false, error: { code: "invalid_input", message: "Invalid fields or consent wording" } });
    const matching = { ...aliased, fields: aliased.fields.map(field => field.name ? { ...field, name: field.id } : field) };
    expect(await service.publish({ context, publication: matching })).toMatchObject({ ok: true });
    const rendered = await service.renderHostedForm({ context, slug: aliased.slug });
    if (!rendered.ok) throw new Error("Expected the hosted form");
    const checkbox = rendered.value.html.match(/<input\b(?=[^>]*\bdata-om-field="marketing")[^>]*>/)?.[0];
    const name = checkbox?.match(/\sname="([^"]+)"/)?.[1];
    expect(name).toBe(emailConsent.fieldId);
    if (!name) throw new Error("Expected a named email consent checkbox");
    const submitted = await service.submitPublic({
      context, slug: aliased.slug, publicationId: aliased.publicationId, attemptId: "aliased-choice",
      body: { ...identifiers, [name]: true },
    });
    expect(submitted).toMatchObject({ ok: true, value: { status: "accepted" } });
  });

  it("hands off an email opt-in with its exact scope when SMS is left unchecked", async () => {
    const { capture } = await accept({ attemptId: "email-only", body: { ...identifiers, marketing: true } });
    expect(capture.consent).toEqual([{
      fieldId: "marketing", choice: true, purpose: "marketing_email", target: "email", topic: emailConsent.topic,
      wordingVersion: emailConsent.wordingVersion, wordingDigest: emailConsent.wordingDigest,
    }]);
  });

  it("hands off an SMS grant separately from an explicit email withdrawal", async () => {
    const { capture } = await accept({ attemptId: "different-choices", body: { ...identifiers, marketing: false, sms: true } });
    expect(capture.consent).toEqual([
      expect.objectContaining({ purpose: "marketing_email", target: "email", choice: false }),
      expect.objectContaining({ purpose: "marketing_sms", target: "sms", choice: true }),
    ]);
  });

  it("emits no consent changes when the same lead returns with blank checkboxes", async () => {
    const first = await accept({ attemptId: "both-checked", body: { ...identifiers, marketing: true, sms: true } });
    const later = await accept({ attemptId: "both-blank", body: identifiers });
    expect(later.capture.consent).toEqual([]);
    expect(fixture.captures()).toEqual([
      expect.objectContaining({ submissionId: first.receipt.submissionId, consent: [
        expect.objectContaining({ target: "email", choice: true }),
        expect.objectContaining({ target: "sms", choice: true }),
      ] }),
      expect.objectContaining({ submissionId: later.receipt.submissionId, consent: [] }),
    ]);
  });

  it("provides both identifiers on the same accepted submission for contact resolution", async () => {
    const { receipt, capture } = await accept({ attemptId: "two-identifiers", body: { ...identifiers, sms: true } });
    const listed = await fixture.service().listSubmissions({ context, publicationId: hosted.publicationId, page: { limit: 10 } });
    expect(listed).toMatchObject({ ok: true, value: { items: [{ id: capture.submissionId, data: { ...identifiers, sms: true } }] } });
    expect(capture.submissionId).toBe(receipt.submissionId);
    expect(fixture.counts()).toEqual({ submissions: 1, jobs: 1, receipts: 1, accepted: 1 });
  });

  it("rejects invalid email before a phone or its SMS choice can reach acceptance", async () => {
    const rejected = await submit({ attemptId: "invalid-email", body: { ...identifiers, email: "bad-email", sms: true } });
    expect(rejected).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fixture.counts()).toEqual({ submissions: 0, jobs: 0, receipts: 0, accepted: 0 });
  });

  it("accepts a form opt-in without attaching a browser-supplied visit token", async () => {
    const { receipt, capture } = await accept({
      attemptId: "spoofed-visit", body: { ...identifiers, marketing: true, measurement: true, om_vt: "supplied-in-answers" },
    });
    expect(capture.consent).toEqual(expect.arrayContaining([expect.objectContaining({ purpose: "measurement", choice: true })]));
    expect(capture).not.toHaveProperty("visitToken");
    const saved = await fixture.submissions.findById({ workspaceId: context.scope.workspaceId, id: receipt.submissionId });
    expect(saved?.data).not.toHaveProperty("om_vt");
  });

  it("uses the ingress visit token even when the browser submits a different token", async () => {
    const { capture } = await accept({
      attemptId: "verified-visit", body: { ...identifiers, om_vt: "supplied-in-answers" },
    }, { visitToken: "verified-at-ingress" });
    expect(capture).toMatchObject({ visitToken: "verified-at-ingress", consent: [] });
  });
});
