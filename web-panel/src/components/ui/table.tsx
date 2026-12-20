import * as React from "react"
import { Table as UiTable, cn } from "@nasnet-community/ui"

// nasnet-ui's Table body is see-through, which shows the grey page behind it;
// give it the card surface until nasnet-ui does so itself.
const Table = React.forwardRef<HTMLTableElement, React.TableHTMLAttributes<HTMLTableElement>>(({ className, ...props }, ref) => (
    <UiTable ref={ref} className={cn("bg-card", className)} {...props} />
))
Table.displayName = "Table"

export { Table }
export {
    TableHeader,
    TableBody,
    TableFooter,
    TableHead,
    TableRow,
    TableCell,
    TableCaption,
} from "@nasnet-community/ui"
