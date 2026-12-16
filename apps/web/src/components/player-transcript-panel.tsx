import type { TranscriptSegment } from "../program";

export type TranscriptTab = "current-script" | "source-note" | "full-script";

type TranscriptPanelProps = {
  isOpen: boolean;
  hasReadableTranscript: boolean;
  sourceTitle: string | null;
  activeSegment: TranscriptSegment | null;
  tab: TranscriptTab;
  onTabChange: (tab: TranscriptTab) => void;
  panelText: string;
  onClose: () => void;
};

export const transcriptTabs: Array<{ id: TranscriptTab; label: string; ariaLabel: string }> = [
  { id: "current-script", label: "当前口播段", ariaLabel: "current transcript segment" },
  { id: "source-note", label: "对应原文", ariaLabel: "source transcript text" },
  { id: "full-script", label: "全文", ariaLabel: "full transcript script" }
];

export function TranscriptPanel({
  isOpen,
  hasReadableTranscript,
  sourceTitle,
  activeSegment,
  tab,
  onTabChange,
  panelText,
  onClose
}: TranscriptPanelProps) {
  if (!isOpen || !hasReadableTranscript) {
    return null;
  }

  return (
    <div className="player-dock__overlay" role="presentation" onClick={onClose}>
      <div
        className="player-dock__transcript-dialog"
        role="dialog"
        aria-label="transcript panel"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="player-dock__transcript-dialog-header">
          <div className="player-dock__transcript-meta">
            <span>{sourceTitle ?? "节目文本"}</span>
            {activeSegment ? <span>{`第 ${activeSegment.index + 1} 段`}</span> : null}
          </div>
          <button
            type="button"
            className="player-dock__icon-button"
            aria-label="close transcript panel"
            onClick={onClose}
          >
            关闭
          </button>
        </div>

        <div className="player-dock__transcript-tabs" role="tablist" aria-label="transcript views">
          {transcriptTabs.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              role="tab"
              aria-label={candidate.ariaLabel}
              aria-selected={tab === candidate.id}
              className="player-dock__transcript-tab"
              data-active={tab === candidate.id}
              onClick={() => onTabChange(candidate.id)}
            >
              {candidate.label}
            </button>
          ))}
        </div>

        <div className="player-dock__transcript-scroll">
          <p className="player-dock__transcript-copy">{panelText}</p>
        </div>
      </div>
    </div>
  );
}
