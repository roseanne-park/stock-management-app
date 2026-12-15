import { forwardRef, useEffect } from "react";

interface FeedbackDialogProps {
  error: string;
  notice: string;
  onDismiss: () => void;
}

export const FeedbackDialog = forwardRef<HTMLDivElement, FeedbackDialogProps>(
  function FeedbackDialog({ error, notice, onDismiss }, ref) {
    const message = error || notice;

    useEffect(() => {
      if (!message) return;
      const timeout = window.setTimeout(onDismiss, 1000);
      return () => window.clearTimeout(timeout);
    }, [message, onDismiss]);

    if (!message) return null;

    return (
      <div className="feedback-backdrop">
        <div
          ref={ref}
          className={`feedback feedback-centered ${error ? "feedback-error" : "feedback-success"}`}
          role={error ? "alertdialog" : "dialog"}
          aria-modal="true"
          aria-labelledby="feedback-title"
          aria-describedby="feedback-description"
          tabIndex={-1}
        >
          <span className="feedback-icon" aria-hidden="true">{error ? "!" : "✓"}</span>
          <div className="feedback-message">
            <strong id="feedback-title">{error ? "Ada kendala" : "Success"}</strong>
            <p id="feedback-description">{message}</p>
          </div>
        </div>
      </div>
    );
  },
);
