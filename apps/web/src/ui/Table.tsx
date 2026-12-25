import type { ReactNode } from 'react';
import { cx } from './cx.js';

export interface TableColumn {
  key: string;
  label: string;
  /** 이름을 보이지 않는 칸(단추만 있는 칸). 화면 읽기 프로그램은 이름을 읽는다. */
  hidden?: boolean;
  end?: boolean;
}

/** 칸마다 뜻이 같은 값을 줄지어 보는 표. 패널 안에 여백 없이(flush) 두고, 좁은 화면에서는 옆으로 민다. 패널 없이 혼자 둘 때는 framed로 바탕을 준다. */
export function Table({ columns, framed = false, children }: { columns: TableColumn[]; framed?: boolean; children: ReactNode }) {
  return (
    // relative: 이름을 감춘 칸의 글(sr-only)이 이 상자 안에 머물게 한다. 없으면 좁은 화면에서 그 글이 화면 전체를 옆으로 밀리게 한다.
    <div className={cx('relative overflow-x-auto', framed && 'rounded-xl bg-surface shadow-card')}>
      <table className="w-full border-collapse text-sm text-text">
        <thead>
          <tr className="border-b border-line">
            {columns.map((column) => (
              <th key={column.key} scope="col" className={cx('h-ctl-lg px-4 text-xs font-medium whitespace-nowrap text-text-3', column.end === true ? 'text-right' : 'text-left')}>
                <span className={cx(column.hidden === true && 'sr-only')}>{column.label}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
    </div>
  );
}

/** 줄을 묶는 이름 줄(상태별 묶음). span은 표의 칸 수다. */
export function TableGroup({ span, children }: { span: number; children: ReactNode }) {
  return (
    <tr className="bg-bg">
      <td colSpan={span} className="px-4 py-1">
        <div className="flex min-h-ctl-sm items-center gap-2 text-xs font-medium text-text-2">{children}</div>
      </td>
    </tr>
  );
}

export function TableRow({ children }: { children: ReactNode }) {
  return <tr>{children}</tr>;
}

/** 표의 한 칸. end는 오른쪽 끝에 붙이는 칸(단추)이다. main은 제목처럼 긴 글이 오는 칸이며, 좁은 화면에서도 글이 몇 글자씩 끊기지 않게 폭을 지킨다. */
export function TableCell({ end = false, main = false, children }: { end?: boolean; main?: boolean; children?: ReactNode }) {
  return (
    <td className="px-4 py-2 align-middle">
      <div className={cx('flex min-h-ctl-md items-center gap-2', end && 'justify-end', main && 'min-w-col sm:min-w-0')}>{children}</div>
    </td>
  );
}
