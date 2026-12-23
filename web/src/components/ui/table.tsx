import MuiTable from "@mui/material/Table";
import MuiTableBody from "@mui/material/TableBody";
import MuiTableCell, { type TableCellProps as MuiTableCellProps } from "@mui/material/TableCell";
import MuiTableContainer from "@mui/material/TableContainer";
import MuiTableHead from "@mui/material/TableHead";
import MuiTableRow from "@mui/material/TableRow";
import MuiTableFooter from "@mui/material/TableFooter";
import * as React from "react";
import { cn } from "@/lib/utils";

type TableProps = React.HTMLAttributes<HTMLTableElement> & {
  containerClassName?: string;
  visibleRows?: number;
};

const Table = React.forwardRef<HTMLTableElement, TableProps>(
  ({ className, containerClassName, visibleRows, ...props }, forwardedRef) => {
    const internalRef = React.useRef<HTMLTableElement | null>(null);
    const [maxHeight, setMaxHeight] = React.useState<number | undefined>();

    React.useLayoutEffect(() => {
      const table = internalRef.current;
      if (!table || !visibleRows) return;
      const header = table.querySelector("thead");
      const completeRows = Math.floor(visibleRows);
      const partialRow = visibleRows - completeRows;
      const rows = Array.from(table.querySelectorAll("tbody > tr:not([data-ranking-details])"));
      const measure = () => {
        if (rows.length <= completeRows) {
          setMaxHeight((previous) => (previous === undefined ? previous : undefined));
          return;
        }
        const lastVisibleRow = rows[completeRows - 1];
        const nextRow = rows[completeRows];
        const fullHeight = lastVisibleRow.getBoundingClientRect().bottom - table.getBoundingClientRect().top;
        const height = Math.ceil(fullHeight + (nextRow?.getBoundingClientRect().height ?? 0) * partialRow);
        setMaxHeight((previous) => (previous === height ? previous : height));
      };
      measure();
      const observer = new ResizeObserver(measure);
      if (header) observer.observe(header);
      rows.slice(0, visibleRows).forEach((row) => observer.observe(row));
      return () => observer.disconnect();
    });

    const setRef = (element: HTMLTableElement | null) => {
      internalRef.current = element;
      if (typeof forwardedRef === "function") forwardedRef(element);
      else if (forwardedRef) forwardedRef.current = element;
    };

    return (
      <MuiTableContainer
        className={cn("relative w-full overflow-auto", containerClassName)}
        style={{ maxHeight }}
      >
        <MuiTable ref={setRef} className={cn("w-full caption-bottom text-sm", className)} {...props} />
      </MuiTableContainer>
    );
  },
);
Table.displayName = "Table";

const TableHeader = React.forwardRef<HTMLTableSectionElement, React.HTMLAttributes<HTMLTableSectionElement>>(
  ({ className, ...props }, ref) => <MuiTableHead ref={ref} className={className} {...props} />,
);
TableHeader.displayName = "TableHeader";

const TableBody = React.forwardRef<HTMLTableSectionElement, React.HTMLAttributes<HTMLTableSectionElement>>(
  ({ className, ...props }, ref) => <MuiTableBody ref={ref} className={className} {...props} />,
);
TableBody.displayName = "TableBody";

const TableFooter = React.forwardRef<HTMLTableSectionElement, React.HTMLAttributes<HTMLTableSectionElement>>(
  ({ className, ...props }, ref) => <MuiTableFooter ref={ref} className={className} {...props} />,
);
TableFooter.displayName = "TableFooter";

const TableRow = React.forwardRef<HTMLTableRowElement, React.HTMLAttributes<HTMLTableRowElement>>(
  ({ className, ...props }, ref) => <MuiTableRow ref={ref} className={className} {...props} />,
);
TableRow.displayName = "TableRow";

const TableHead = React.forwardRef<HTMLTableCellElement, MuiTableCellProps>(
  ({ className, ...props }, ref) => (
    <MuiTableCell ref={ref} component="th" scope="col" variant="head" className={className} {...props} />
  ),
);
TableHead.displayName = "TableHead";

const TableCell = React.forwardRef<HTMLTableCellElement, MuiTableCellProps>(
  ({ className, ...props }, ref) => (
    <MuiTableCell ref={ref} component="td" variant="body" className={className} {...props} />
  ),
);
TableCell.displayName = "TableCell";

const TableCaption = React.forwardRef<HTMLTableCaptionElement, React.HTMLAttributes<HTMLTableCaptionElement>>(
  ({ className, ...props }, ref) => <caption ref={ref} className={className} {...props} />,
);
TableCaption.displayName = "TableCaption";

export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption };
