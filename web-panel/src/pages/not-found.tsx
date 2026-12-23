import { Link } from "react-router"
import { Button } from "@/components/ui/button"
import { FileQuestion } from "lucide-react"
import { useTranslation } from "react-i18next"

export default function NotFound() {
  const { t } = useTranslation("common")
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="flex flex-col items-center space-y-4 text-center px-4">
        <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center">
          <FileQuestion className="w-8 h-8 text-muted-foreground" />
        </div>
        <h1 className="text-2xl font-semibold">{t("notFound.title")}</h1>
        <p className="text-sm text-muted-foreground max-w-md">
          {t("notFound.description")}
        </p>
        <Button asChild>
          <Link to="/dashboard">{t("notFound.back")}</Link>
        </Button>
      </div>
    </div>
  )
}
