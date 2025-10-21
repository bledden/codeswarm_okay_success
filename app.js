/**
 * CODE SWARM Landing Page - Interaction Layer
 * - FileUploadHandler
 * - TextPromptHandler
 * - AccessibilityManager
 *
 * Production-quality, accessible, defensive JavaScript.
 */

(() => {
  "use strict";

  /**
   * Utility helpers
   */
  const $$ = {
    qs: (sel, root = document) => root.querySelector(sel),
    qsa: (sel, root = document) => Array.from(root.querySelectorAll(sel)),
    noop: () => {},
    clamp: (n, min, max) => Math.min(Math.max(n, min), max),
    humanFileSize(bytes) {
      const thresh = 1024;
      if (Math.abs(bytes) < thresh) return bytes + " B";
      const units = ["KB", "MB", "GB", "TB"];
      let u = -1;
      do {
        bytes /= thresh;
        ++u;
      } while (Math.abs(bytes) >= thresh && u < units.length - 1);
      return bytes.toFixed(1) + " " + units[u];
    },
    isNonEmptyString(v) {
      return typeof v === "string" && v.trim().length > 0;
    },
    createElement(tag, { className, attrs = {}, html = "" } = {}) {
      const el = document.createElement(tag);
      if (className) el.className = className;
      for (const [k, v] of Object.entries(attrs)) {
        if (v === false || v === null || v === undefined) continue;
        el.setAttribute(k, v === true ? "" : String(v));
      }
      if (html) el.innerHTML = html;
      return el;
    },
  };

  /**
   * AccessibilityManager
   * - Announcements (ARIA live region)
   * - Focus trapping for modals
   * - External link normalization
   */
  class AccessibilityManager {
    constructor() {
      /** @private */
      this.liveRegion = null;
      /** @private */
      this.focusTrap = {
        active: false,
        container: null,
        prevFocus: null,
        keyHandler: null,
      };
      this.initLiveRegion();
      this.normalizeExternalLinks();
    }

    /**
     * Initialize or retrieve the ARIA live region for polite announcements.
     */
    initLiveRegion() {
      // Create a single, shared live region for the app
      const region = $$.createElement("div", {
        className: "visually-hidden",
        attrs: { role: "status", "aria-live": "polite", "aria-atomic": "true" },
      });
      document.body.appendChild(region);
      this.liveRegion = region;
    }

    /**
     * Announce a message to assistive technology users.
     * @param {string} message
     */
    announce(message) {
      if (!this.liveRegion) return;
      // Clear first to ensure the message is re-announced even if identical
      this.liveRegion.textContent = "";
      // Slight delay ensures screen readers catch changes
      window.setTimeout(() => {
        this.liveRegion.textContent = message;
      }, 30);
    }

    /**
     * Trap keyboard focus within a container (modal/dialog).
     * @param {HTMLElement} container
     */
    trapFocus(container) {
      if (!container) return;
      const focusableSelectors = [
        'a[href]',
        'area[href]',
        'input:not([disabled]):not([type="hidden"])',
        'select:not([disabled])',
        'textarea:not([disabled])',
        'button:not([disabled])',
        'iframe',
        'object',
        'embed',
        '[contenteditable]',
        '[tabindex]:not([tabindex^="-"])',
      ].join(",");

      const getFocusable = () =>
        $$.qsa(focusableSelectors, container).filter(
          (el) => el.offsetParent !== null || el === document.activeElement
        );

      const handleKeydown = (e) => {
        if (e.key === "Tab") {
          const focusables = getFocusable();
          if (focusables.length === 0) {
            e.preventDefault();
            return;
          }
          const first = focusables[0];
          const last = focusables[focusables.length - 1];

          if (e.shiftKey) {
            if (document.activeElement === first) {
              last.focus();
              e.preventDefault();
            }
          } else {
            if (document.activeElement === last) {
              first.focus();
              e.preventDefault();
            }
          }
        } else if (e.key === "Escape") {
          // Dispatch a cancel event which modal can listen for
          container.dispatchEvent(new CustomEvent("requestClose", { bubbles: true }));
        }
      };

      this.focusTrap.prevFocus = document.activeElement;
      this.focusTrap.container = container;
      this.focusTrap.active = true;
      this.focusTrap.keyHandler = handleKeydown;

      document.addEventListener("keydown", handleKeydown, true);

      // Focus the first focusable element, or container as fallback
      const focusables = getFocusable();
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        container.setAttribute("tabindex", "-1");
        container.focus();
      }
    }

    /**
     * Release focus trap, restoring focus to the previously focused element.
     */
    releaseFocus() {
      if (!this.focusTrap.active) return;
      document.removeEventListener("keydown", this.focusTrap.keyHandler, true);
      const { prevFocus } = this.focusTrap;
      this.focusTrap = { active: false, container: null, prevFocus: null, keyHandler: null };
      if (prevFocus && typeof prevFocus.focus === "function") {
        prevFocus.focus();
      }
    }

    /**
     * Normalize external links that lack protocol to avoid relative navigation.
     * Specifically fixes the GitHub link per architecture spec.
     */
    normalizeExternalLinks() {
      const anchors = $$.
        qsa('a[href^="github.com/"], a[href^="www.github.com/"], a[href^="gitlab.com/"]');
      anchors.forEach((a) => {
        const href = a.getAttribute("href");
        // If it already includes a protocol, skip
        if (/^https?:\/\//i.test(href)) return;
        // Normalize to https
        const normalized = `https://${href}`;
        a.setAttribute("href", normalized);
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
      });
    }
  }

  /**
   * FileUploadHandler
   * - Orchestrates opening the file picker
   * - Validates selection (size/type)
   * - Announces results to users
   */
  class FileUploadHandler {
    /**
     * @param {HTMLInputElement} fileInput
     * @param {HTMLButtonElement} triggerBtn
     * @param {{
     *  maxFileSizeMB?: number,
     *  maxTotalSizeMB?: number,
     *  allowedExts?: string[],
     *  onResult?: Function,
     *  accessibility?: AccessibilityManager
     * }} options
     */
    constructor(fileInput, triggerBtn, options = {}) {
      if (!(fileInput instanceof HTMLInputElement) || fileInput.type !== "file") {
        throw new Error("FileUploadHandler: fileInput must be an <input type='file'> element.");
      }
      if (!(triggerBtn instanceof HTMLButtonElement)) {
        throw new Error("FileUploadHandler: triggerBtn must be a <button> element.");
      }

      this.fileInput = fileInput;
      this.triggerBtn = triggerBtn;
      this.maxFileSizeMB = options.maxFileSizeMB ?? 10; // per file
      this.maxTotalSizeMB = options.maxTotalSizeMB ?? 25; // total
      this.allowedExts = options.allowedExts ?? this._deriveAllowedExtensionsFromInput();
      this.onResult = typeof options.onResult === "function" ? options.onResult : $$.noop;
      this.a11y = options.accessibility ?? new AccessibilityManager();

      this._bindEvents();
      this._setupDragAndDrop();
    }

    _deriveAllowedExtensionsFromInput() {
      const accept = this.fileInput.getAttribute("accept") || "";
      return accept
        .split(",")
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean)
        .map((x) => (x.startsWith(".") ? x.slice(1) : x));
    }

    _bindEvents() {
      this.triggerBtn.addEventListener("click", () => {
        try {
          this.fileInput.value = ""; // Reset so selecting the same file triggers change
          this.fileInput.click();
        } catch (err) {
          console.error("File dialog open failed:", err);
          this.a11y.announce("Unable to open file dialog.");
        }
      });

      this.fileInput.addEventListener("change", (e) => {
        const files = Array.from(e.target.files || []);
        if (!files.length) {
          this.a11y.announce("No files selected.");
          this.onResult({ files: [], summary: "No files selected.", errors: [] });
          return;
        }
        this._handleFiles(files);
      });
    }

    _setupDragAndDrop() {
      // Enhance UX by supporting DnD anywhere on the document
      const onPrevent = (e) => {
        e.preventDefault();
        e.stopPropagation();
      };

      ["dragenter", "dragover", "dragleave", "drop"].forEach((eventName) => {
        document.addEventListener(eventName, onPrevent);
      });

      document.addEventListener("drop", (e) => {
        const dt = e.dataTransfer;
        if (!dt) return;
        const files = Array.from(dt.files || []);
        if (!files.length) return;
        this._handleFiles(files);
      });
    }

    _handleFiles(files) {
      const { validFiles, errors } = this._validateFiles(files);
      const totalBytes = validFiles.reduce((acc, f) => acc + (f.size || 0), 0);

      let summary;
      if (validFiles.length === 0) {
        summary = "No valid files. " + (errors[0] || "Please check file types and sizes.");
      } else {
        const names = validFiles.map((f) => f.name).join(", ");
        summary = `${validFiles.length} file(s) accepted (${$$.humanFileSize(
          totalBytes
        )} total): ${names}`;
      }

      if (errors.length) {
        console.warn("File validation issues:", errors);
      }

      this.a11y.announce(summary);
      this.onResult({
        files: validFiles,
        summary,
        errors,
      });

      // Optional: read small files content for future processing (not required, safe-guarded)
      // Here just to validate the reader pattern; not used further.
      validFiles.forEach((file) => {
        if (file.size <= 1024 * 512) {
          const reader = new FileReader();
          reader.onerror = () => {
            console.debug(`Skipping read for ${file.name} due to read error.`);
          };
          reader.onload = () => {
            // Intentionally no-op; future extension point
          };
          try {
            reader.readAsText(file);
          } catch (e) {
            // Ignore reading issues
          }
        }
      });
    }

    _validateFiles(files) {
      const errors = [];
      const valid = [];

      const maxPer = this.maxFileSizeMB * 1024 * 1024;
      const maxTotal = this.maxTotalSizeMB * 1024 * 1024;

      // Deduplicate by name + size
      const seen = new Set();

      let runningTotal = 0;

      for (const f of files) {
        if (!(f instanceof File)) continue;

        const key = `${f.name}|${f.size}`;
        if (seen.has(key)) {
          errors.push(`Duplicate file skipped: ${f.name}`);
          continue;
        }
        seen.add(key);

        if (f.size === 0) {
          errors.push(`Empty file skipped: ${f.name}`);
          continue;
        }

        if (f.size > maxPer) {
          errors.push(
            `${f.name} exceeds per-file limit of ${this.maxFileSizeMB} MB (${$$.humanFileSize(
              f.size
            )}).`
          );
          continue;
        }

        // Extension check if allowed list is present
        if (this.allowedExts && this.allowedExts.length) {
          const ext = (f.name.split(".").pop() || "").toLowerCase();
          if (!this.allowedExts.includes(ext)) {
            errors.push(`Unsupported file type: ${f.name}`);
            continue;
          }
        }

        // Check running total
        if (runningTotal + f.size > maxTotal) {
          errors.push(
            `Total size exceeds ${this.maxTotalSizeMB} MB, skipping: ${f.name}`
          );
          continue;
        }

        runningTotal += f.size;
        valid.push(f);
      }

      return { validFiles: valid, errors };
    }
  }

  /**
   * TextPromptHandler
   * - Opens an accessible modal with a textarea prompt
   * - Validates input and exposes the result via callback
   */
  class TextPromptHandler {
    /**
     * @param {HTMLButtonElement} triggerBtn
     * @param {{
     *  maxLength?: number,
     *  onSubmit?: Function,
     *  accessibility?: AccessibilityManager,
     *  storageKey?: string
     * }} options
     */
    constructor(triggerBtn, options = {}) {
      if (!(triggerBtn instanceof HTMLButtonElement)) {
        throw new Error("TextPromptHandler: triggerBtn must be a <button> element.");
      }
      this.triggerBtn = triggerBtn;
      this.maxLength = options.maxLength ?? 500;
      this.onSubmit = typeof options.onSubmit === "function" ? options.onSubmit : $$.noop;
      this.a11y = options.accessibility ?? new AccessibilityManager();
      this.storageKey = options.storageKey ?? "__codeswarm_prompt_v1";

      this.triggerBtn.addEventListener("click", () => this.openModal());
    }

    openModal() {
      // Build modal elements
      const modal = $$.createElement("div", {
        className: "modal",
        attrs: { role: "presentation" },
      });

      const overlay = $$.createElement("div", {
        className: "modal__overlay",
        attrs: { "data-testid": "modal-overlay" },
      });

      const dialog = $$.createElement("div", {
        className: "modal__dialog",
        attrs: {
          role: "dialog",
          "aria-modal": "true",
          "aria-labelledby": "prompt-title",
          "aria-describedby": "prompt-desc",
          "data-testid": "modal-dialog",
        },
      });

      const saved = this._loadSaved();
      const charCount = (saved || "").length;

      dialog.innerHTML = `
        <h2 id="prompt-title" class="modal__title">Describe your swarm</h2>
        <p id="prompt-desc" class="modal__desc">
          Briefly describe your project, idea, or the codebase you want to swarm.
        </p>
        <textarea
          id="prompt-input"
          class="modal__textarea"
          maxlength="${this.maxLength}"
          aria-label="Project description"
          placeholder="Example: A TypeScript monorepo with services for auth, billing, and analytics..."
        >${this._escapeHTML(saved)}</textarea>

        <div class="modal__meta">
          <span id="prompt-hint">Press Enter + Submit or use the button below.</span>
          <span id="char-counter" aria-live="polite">${charCount}/${this.maxLength}</span>
        </div>

        <div class="modal__actions">
          <button type="button" class="btn btn--ghost" data-action="cancel">Cancel</button>
          <button type="button" class="btn btn--primary" data-action="submit">Submit</button>
        </div>
      `;

      modal.appendChild(overlay);
      modal.appendChild(dialog);
      document.body.appendChild(modal);

      const textarea = $$.qs("#prompt-input", dialog);
      const counter = $$.qs("#char-counter", dialog);
      const cancelBtn = $$.qs('button[data-action="cancel"]', dialog);
      const submitBtn = $$.qs('button[data-action="submit"]', dialog);

      // Update counter live
      const updateCounter = () => {
        const len = textarea.value.length;
        counter.textContent = `${len}/${this.maxLength}`;
        // Slight visual cue: disable submit when empty/whitespace only
        const valid = $$.isNonEmptyString(textarea.value);
        submitBtn.disabled = !valid;
      };
      updateCounter();

      // Listeners
      const onInput = () => updateCounter();
      textarea.addEventListener("input", onInput);

      const close = () => {
        modal.removeEventListener("requestClose", onRequestClose);
        overlay.removeEventListener("click", close);
        cancelBtn.removeEventListener("click", close);
        submitBtn.removeEventListener("click", onSubmitClick);
        textarea.removeEventListener("keydown", onTextareaKeydown);
        textarea.removeEventListener("input", onInput);

        modal.remove();
        this.a11y.releaseFocus();
      };

      const onRequestClose = () => {
        this.a11y.announce("Dialog closed");
        close();
      };

      const onSubmitClick = () => {
        const value = textarea.value.trim();
        if (!value) {
          this.a11y.announce("Please enter a description before submitting.");
          return;
        }
        const payload = { prompt: value, length: value.length };
        try {
          this._save(value);
        } catch {
          // Non-critical if storage fails
        }
        this.a11y.announce("Prompt submitted.");
        this.onSubmit(payload);
        close();
      };

      const onTextareaKeydown = (e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          onSubmitClick();
        }
      };

      modal.addEventListener("requestClose", onRequestClose);
      overlay.addEventListener("click", close);
      cancelBtn.addEventListener("click", close);
      submitBtn.addEventListener("click", onSubmitClick);
      textarea.addEventListener("keydown", onTextareaKeydown);

      // Focus management
      this.a11y.trapFocus(dialog);
    }

    _save(value) {
      try {
        localStorage.setItem(this.storageKey, value);
      } catch {
        // Storage can fail in private modes; ignore silently
      }
    }

    _loadSaved() {
      try {
        return localStorage.getItem(this.storageKey) || "";
      } catch {
        return "";
      }
    }

    _escapeHTML(str) {
      return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    }
  }

  /**
   * App Controller
   * Wires up the feature classes and exposes test hooks.
   */
  class App {
    constructor() {
      // DOM
      this.fileInput = $$.qs("#file-input");
      this.fileButton = $$.qs("#file-upload-btn");
      this.promptButton = $$.qs("#text-prompt-btn");

      if (!this.fileInput || !this.fileButton || !this.promptButton) {
        throw new Error("Initialization error: Required DOM elements not found.");
      }

      // Accessibility manager (shared)
      this.a11y = new AccessibilityManager();

      // Instantiate handlers
      this.fileUploader = new FileUploadHandler(this.fileInput, this.fileButton, {
        maxFileSizeMB: 10,
        maxTotalSizeMB: 25,
        accessibility: this.a11y,
        onResult: ({ files, summary, errors }) => {
          console.log("[FileUpload] Summary:", summary);
          if (errors.length) console.warn("[FileUpload] Errors:", errors);
          if (files.length) console.table(files.map((f) => ({
            name: f.name,
            size: f.size,
            type: f.type || "(unknown)",
          })));
        },
      });

      this.textPrompt = new TextPromptHandler(this.promptButton, {
        maxLength: 500,
        accessibility: this.a11y,
        onSubmit: ({ prompt, length }) => {
          console.log("[TextPrompt] Received:", { length, prompt });
        },
      });

      // Extra safety: ensure external links are normalized (e.g., footer link)
      this.a11y.normalizeExternalLinks();
    }
  }

  // Bootstrap safely after DOM is ready (defer is used, but double-guard)
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      window.__app = new App();
    });
  } else {
    window.__app = new App();
  }
})();