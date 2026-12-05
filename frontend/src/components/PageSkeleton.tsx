import "./skeleton.css";

type PageSkeletonProps = {
  variant?: "dashboard" | "table" | "cards";
  rows?: number;
};

export default function PageSkeleton({ variant = "cards", rows = 5 }: PageSkeletonProps) {
  if (variant === "dashboard") {
    return (
      <div className="skeleton-page" aria-label="Loading dashboard" role="status">
        <div className="skeleton-stats">
          {Array.from({ length: 5 }, (_, index) => <div className="skeleton-block skeleton-stat" key={index} />)}
        </div>
        <div className="skeleton-columns">
          <div className="skeleton-block skeleton-chart" />
          <div className="skeleton-block skeleton-chart" />
        </div>
        <div className="skeleton-columns">
          <div className="skeleton-block skeleton-list" />
          <div className="skeleton-block skeleton-list" />
        </div>
        <span className="sr-only">Loading content…</span>
      </div>
    );
  }

  if (variant === "table") {
    return (
      <div className="skeleton-table" aria-label="Loading records" role="status">
        <div className="skeleton-block skeleton-table-head" />
        {Array.from({ length: rows }, (_, index) => <div className="skeleton-block skeleton-table-row" key={index} />)}
        <span className="sr-only">Loading records…</span>
      </div>
    );
  }

  return (
    <div className="skeleton-cards" aria-label="Loading cards" role="status">
      {Array.from({ length: rows }, (_, index) => <div className="skeleton-block skeleton-card" key={index} />)}
      <span className="sr-only">Loading content…</span>
    </div>
  );
}
