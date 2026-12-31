(() => {
  const form = document.querySelector('form[action="/api/forms"]');
  const submit = form.querySelector('button[type="submit"]');
  const status = document.getElementById("form-status");
  const initialNote = status.textContent;
  const help = document.getElementById("form-help");
  const media = form.elements.namedItem("attachment");
  const repair = form.elements.namedItem("kind").value === "repair";
  let submissionId;

  submit.disabled = false;
  status.hidden = repair;
  help.hidden = true;

  form.addEventListener("input", () => {
    submissionId = null;
    status.hidden = repair;
    status.textContent = initialNote;
    help.hidden = true;
  });

  media?.addEventListener("change", () => {
    const file = media.files[0];
    let error = "";
    if (file && !/\.(jpe?g|png|webp|heic|heif|mp4|mov|webm)$/i.test(file.name)) {
      error = "Choose one of the listed photo or video formats.";
    } else if (file && file.size > 2900000) {
      error = "Choose a file up to 2.9 MB.";
    }
    media.setCustomValidity(error);
    media.reportValidity();
  });

  // The repair wizard handles validation and intermediate steps first.
  form.addEventListener("submit", async (event) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (submit.disabled) return;

    submit.disabled = true;
    status.hidden = false;
    help.hidden = true;
    status.textContent = "Sending…";
    let failure = "We couldn’t confirm your submission. Your answers are still here.";
    try {
      submissionId ||= crypto.randomUUID();
      const data = new FormData(form);
      data.set("submission_id", submissionId);
      if (media && !media.files.length) data.delete("attachment");
      form.inert = true;
      const response = await fetch(form.action, {
        method: "POST",
        body: data,
        signal: AbortSignal.timeout(30000)
      });
      const result = await response.json();
      if (!response.ok || result.ok !== true || (repair && !result.reference)) {
        if (typeof result.error === "string" && result.error) failure = result.error;
        throw new Error(failure);
      }

      form.reset();
      if (repair) {
        document.getElementById("ack-ref").textContent = result.reference;
        document.getElementById("receipt-status").textContent = result.receiptSent
          ? "Your confirmation email has been queued."
          : "We couldn’t confirm that your email was sent. Save the reference above. You don’t need to submit another report.";
        const card = document.getElementById("ack-card");
        card.classList.add("is-visible");
        form.replaceWith(card);
        document.querySelectorAll('a[href="#repair-form"]').forEach(link => link.href = "#ack-card");
        document.getElementById("ack-heading").focus({ preventScroll: true });
        card.scrollIntoView({ block: "start" });
      } else {
        status.textContent = "Thank you. Your enquiry has been sent.";
        submit.disabled = false;
      }
    } catch {
      status.textContent = failure;
      help.hidden = false;
      submit.disabled = false;
    } finally {
      form.inert = false;
    }
  });
})();
