import { createContext, type ReactNode, useContext } from "react"
import type { ProjectForm } from "../form.vibe"

const ProjectFormContext = createContext<ProjectForm | undefined>(undefined)

export function ProjectFormProvider({ value, children }: { readonly value: ProjectForm | undefined; readonly children?: ReactNode }) {
  return <ProjectFormContext value={value}>{children}</ProjectFormContext>
}

export function useProjectForm(): ProjectForm | undefined {
  return useContext(ProjectFormContext)
}
