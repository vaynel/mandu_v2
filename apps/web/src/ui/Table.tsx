import type { ReactNode } from 'react';
import { cx } from './cx.js';

export interface TableColumn {
  key: string;
  label: string;
  /** 이름을 보이지 않는 칸(단추만 있는 칸). 화면 읽기 프로그램은 이름을 읽는다. */
  hidden?: boolean;
  end?: boolean;
}

/** 칸마다 뜻이 같은 값을 줄지어 보는 표. 패널 안에 여백 없이(flush) 두고, 좁은 화면에서는 옆으로 민다. */
export function Table({ columns, children }: { columns: TableColumn[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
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

export function TableRow({ children }: { children: ReactNode }) {
  return <tr>{children}</tr>;
}

/** 표의 한 칸. end는 오른쪽 끝에 붙이는 칸(단추)이다. */
export function TableCell({ end = false, children }: { end?: boolean; children?: ReactNode }) {
  return (
    <td className="px-4 py-2 align-middle">
      <div className={cx('flex min-h-ctl-md items-center gap-2', end && 'justify-end')}>{children}</div>
    </td>
  );
}
