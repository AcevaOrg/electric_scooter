import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronRight, SearchCheck } from 'lucide-react';
import { EmptyState, IconChip, Page, PageHeader, Pill } from '@/components/showroom/common';
import { useShowroom } from '@/contexts/useShowroom';
import { useShowMore } from '@/components/showroom/showMore';
import { findDataProblems, type DataProblem, type ProblemArea } from '@/lib/showroom/validation';

const AREAS: ProblemArea[] = ['Money', 'Bookings', 'Registrations', 'Scooters in stock', 'Scooter models', 'Parts', 'Customers'];
/** Lines drawn per area before "Show more": hundreds of lines at once made the page slow to open. */
const PER_AREA = 50;

/**
 * Saved values that break the checks the app now makes on every save: mistakes made before the
 * checks existed, or brought in by an Excel import. Each line opens the screen where it is fixed.
 */
export default function DataCheck() {
  const { data, derived, settings } = useShowroom();
  const problems = useMemo(() => findDataProblems(data, derived, settings), [data, derived, settings]);
  const errors = problems.filter((p) => p.level === 'error').length;

  return (
    <Page>
      <PageHeader
        title="Check data"
        icon={<SearchCheck className="h-5 w-5" />}
        subtitle={
          problems.length
            ? `${problems.length} thing${problems.length === 1 ? '' : 's'} to look at${errors ? `, ${errors} of them clearly wrong` : ''}. Open each one and correct it.`
            : undefined
        }
      />
      {problems.length === 0 ? (
        <EmptyState icon={<CheckCircle2 />} title="All clear" text="Prices, payments, registrations and customers all pass the checks." />
      ) : (
        <div className="space-y-4">
          {AREAS.map((area) => {
            const list = problems.filter((p) => p.area === area);
            if (!list.length) return null;
            const bad = list.some((p) => p.level === 'error');
            return (
              <section key={area} className="overflow-hidden rounded-xl border bg-card shadow-card">
                <div className="flex items-center gap-2.5 px-5 pb-2 pt-5">
                  <h2 className="text-[17px] font-semibold tracking-tight">{area}</h2>
                  <Pill tone={bad ? 'bad' : 'warn'}>{list.length}</Pill>
                </div>
                <ProblemList list={list} />
              </section>
            );
          })}
          <p className="flex flex-wrap items-center gap-2 text-[13.5px] text-muted-foreground">
            <Pill tone="bad">Clearly wrong</Pill>
            <Pill tone="warn">Unusual, check it</Pill>
          </p>
        </div>
      )}
    </Page>
  );
}

/** One area's lines, a page at a time. */
function ProblemList({ list }: { list: DataProblem[] }) {
  const { visible, more } = useShowMore(list, PER_AREA);
  return (
    <>
      <ul className="flex flex-col gap-0.5 px-2 pb-3">
        {visible.map((p) => (
          <li key={p.key}>
            <Link to={p.to} className="group flex items-center gap-3.5 rounded-xl px-3 py-2.5 transition-colors hover:bg-muted/60">
              <IconChip tone={p.level === 'error' ? 'bad' : 'warn'} className="h-10 w-10 rounded-xl">
                {p.level === 'error' ? <AlertTriangle /> : <AlertCircle />}
              </IconChip>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{p.title}</span>
                <span className="block text-[13.5px] text-muted-foreground">{p.detail}</span>
              </span>
              <span className="flex shrink-0 items-center gap-0.5 rounded-lg px-2 py-1 text-[13.5px] font-medium text-primary group-hover:bg-primary/10">
                Fix <ChevronRight className="h-4 w-4" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {more}
    </>
  );
}
