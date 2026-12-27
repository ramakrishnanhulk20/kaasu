import type { Story } from "./Story";

/** Under the necklace. Title and line each fade in again when their own meaning changes. */
export function Caption({ story }: { story: Story }) {
  return (
    <div className="caption-wrap">
      <div className="caption">
        {story.big === null && (
          <p key={`title:${story.titleKey}`} className="caption-title caption-in">
            {story.title}
          </p>
        )}
        <div key={`line:${story.lineKey}`} className="caption-line caption-in">
          {story.line}
        </div>
      </div>
    </div>
  );
}
