/** @jsxImportSource react */
import { createRoot } from "react-dom/client"
import { ApprovalCard } from "../../src/approvals/ApprovalCard"
import { Card, CardContent } from "../../src/card"
import { Input, Textarea } from "../../src/input"
import { Select, SelectTrigger } from "../../src/select"
import { SmithersUiStyles } from "../../src/styles"

createRoot(document.getElementById("root")!).render(
  <>
    <SmithersUiStyles withTheme={document.documentElement.hasAttribute("data-themed")} />
    <Card>
      <CardContent>
        <Input aria-label="Search pulls" placeholder="Search pulls" />
        <Textarea aria-label="Description" />
        <Select>
          <SelectTrigger aria-label="Sort">Updated</SelectTrigger>
        </Select>
      </CardContent>
    </Card>
    <ApprovalCard title="Review changes" state="requested" defaultNote="" />
  </>
)
