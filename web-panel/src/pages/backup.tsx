import { useState, useRef, useCallback, useMemo } from "react"
import { Trans, useTranslation } from "react-i18next"
import { PageHeader } from "@/components/shared/page-header"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Input } from "@/components/ui/input"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { useBackups, useCreateBackup, useDeleteBackup, useRestoreBackup, useRestoreFromExisting } from "@/lib/queries"
import { getBackupDownloadUrl } from "@/lib/api/backup"
import { formatDateTime } from "@/lib/utils"
import { toast } from "@/lib/toast"
import { Download, Loader2, SlidersHorizontal, Upload } from "lucide-react"
import { ImportSettingsDialog } from "@/components/settings/import-settings-dialog"
import { useExportSettings, useSettings } from "@/lib/queries/use-settings"
import { flattenSettings } from "@/lib/domain/setting"
import { Skeleton } from "@/components/ui/skeleton"
import {
    HiOutlineDatabase,
    HiOutlineDownload,
    HiOutlineTrash,
    HiOutlineUpload,
    HiOutlinePlus,
    HiOutlineArchive,
    HiOutlineExclamation,
    HiOutlineShieldCheck,
    HiOutlineRefresh,
} from "react-icons/hi"

export default function BackupPage() {
    const { t } = useTranslation("settings")
    const exportSettings = useExportSettings()
    const { data: settings } = useSettings()
    const settingsValues = useMemo(() => flattenSettings(settings), [settings])
    const [importOpen, setImportOpen] = useState(false)
    const { data: backups = [], isLoading } = useBackups()
    const createBackup = useCreateBackup()
    const deleteBackup = useDeleteBackup()
    const restoreBackup = useRestoreBackup()
    const restoreFromExisting = useRestoreFromExisting()
    const confirm = useConfirm()

    // Restore dialog state
    const [restoreDialogOpen, setRestoreDialogOpen] = useState(false)
    const [restoreFile, setRestoreFile] = useState<File | null>(null)
    const [confirmText, setConfirmText] = useState("")
    const fileInputRef = useRef<HTMLInputElement>(null)

    // Restore-from-existing dialog state
    const [restoreExistingDialogOpen, setRestoreExistingDialogOpen] = useState(false)
    const [restoreExistingFilename, setRestoreExistingFilename] = useState("")
    const [confirmExistingText, setConfirmExistingText] = useState("")

    // Restart required banner
    const [restartRequired, setRestartRequired] = useState(false)

    // Drag-and-drop state
    const [isDragOver, setIsDragOver] = useState(false)

    const handleFileSelect = useCallback((file: File) => {
        if (!file.name.endsWith(".sql")) {
            toast.error(t("backup.onlySql"))
            return
        }
        setRestoreFile(file)
        setConfirmText("")
        setRestoreDialogOpen(true)
    }, [t])

    const handleFileInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0]
        if (file) {
            handleFileSelect(file)
        }
        // Reset so same file can be re-selected
        e.target.value = ""
    }, [handleFileSelect])

    const handleDrop = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        setIsDragOver(false)
        const file = e.dataTransfer.files?.[0]
        if (file) {
            handleFileSelect(file)
        }
    }, [handleFileSelect])

    const handleDragOver = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        setIsDragOver(true)
    }, [])

    const handleDragLeave = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        setIsDragOver(false)
    }, [])

    const handleRestore = useCallback(() => {
        if (!restoreFile) return
        setRestoreDialogOpen(false)
        restoreBackup.mutate(restoreFile, {
            onSuccess: (data) => {
                if (data.requires_restart) {
                    setRestartRequired(true)
                }
            },
            onSettled: () => {
                setRestoreFile(null)
                setConfirmText("")
            },
        })
    }, [restoreFile, restoreBackup])

    const handleRestoreFromExisting = useCallback((filename: string) => {
        setRestoreExistingFilename(filename)
        setConfirmExistingText("")
        setRestoreExistingDialogOpen(true)
    }, [])

    const executeRestoreFromExisting = useCallback(() => {
        if (!restoreExistingFilename) return
        setRestoreExistingDialogOpen(false)
        restoreFromExisting.mutate(restoreExistingFilename, {
            onSuccess: (data) => {
                if (data.requires_restart) {
                    setRestartRequired(true)
                }
            },
            onSettled: () => {
                setRestoreExistingFilename("")
                setConfirmExistingText("")
            },
        })
    }, [restoreExistingFilename, restoreFromExisting])

    const handleDownload = useCallback(async (filename: string) => {
        try {
            const url = getBackupDownloadUrl(filename)
            const response = await fetch(url, { credentials: "include" })
            if (!response.ok) {
                throw new Error(t("backup.downloadFailedStatus", { status: response.statusText }))
            }
            const blob = await response.blob()
            const a = document.createElement("a")
            a.href = URL.createObjectURL(blob)
            a.download = filename
            document.body.appendChild(a)
            a.click()
            document.body.removeChild(a)
            URL.revokeObjectURL(a.href)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t("backup.downloadFailed"))
        }
    }, [t])

    const handleDelete = useCallback(async (filename: string) => {
        const ok = await confirm({
            title: t("backup.deleteTitle"),
            description: t("backup.deleteText", { filename }),
            confirmLabel: t("backup.delete"),
            variant: "destructive",
        })
        if (ok) {
            deleteBackup.mutate(filename)
        }
    }, [confirm, deleteBackup, t])

    const formatFileSize = (bytes: number) => {
        if (restoreFile && bytes === restoreFile.size) {
            const units = ["B", "KB", "MB", "GB"]
            let size = bytes
            let unitIndex = 0
            while (size >= 1024 && unitIndex < units.length - 1) {
                size /= 1024
                unitIndex++
            }
            return `${size.toFixed(1)} ${units[unitIndex]}`
        }
        return ""
    }

    const isBusy = createBackup.isPending || deleteBackup.isPending || restoreBackup.isPending || restoreFromExisting.isPending

    return (
        <div className="space-y-6 animate-in fade-in duration-500">
            {/* Page Header */}
            <PageHeader
                title={t("backup.title")}
                description={t("backup.description")}
            />

            {/* Restart Required Banner */}
            {restartRequired && (
                <Alert variant="destructive">
                    <HiOutlineExclamation className="w-4 h-4" />
                    <AlertDescription>
                        <Trans t={t} i18nKey="backup.restored" components={{ b: <strong /> }} />
                    </AlertDescription>
                </Alert>
            )}

            {/* Top Section: Create + Restore side by side */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Create Backup Card */}
                <Card>
                    <CardHeader>
                        <CardTitle className="flex items-center gap-2">
                            <HiOutlineDatabase className="w-5 h-5" />
                            {t("backup.create.title")}
                        </CardTitle>
                        <CardDescription>
                            {t("backup.create.description")}
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <Button variant="success"
                            onClick={() => createBackup.mutate()}
                            disabled={isBusy}
                            className="w-full"
                        >
                            {createBackup.isPending ? (
                                <>
                                    <Loader2 className="w-4 h-4 me-2 animate-spin" />
                                    {t("backup.create.creating")}
                                </>
                            ) : (
                                <>
                                    <HiOutlinePlus className="w-4 h-4 me-2" />
                                    {t("backup.create.button")}
                                </>
                            )}
                        </Button>
                    </CardContent>
                </Card>

                {/* Restore Card */}
                <Card>
                    <CardHeader>
                        <CardTitle className="flex items-center gap-2">
                            <HiOutlineUpload className="w-5 h-5" />
                            {t("backup.restore.title")}
                        </CardTitle>
                        <CardDescription>
                            {t("backup.restore.description")}
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept=".sql"
                            onChange={handleFileInputChange}
                            className="hidden"
                        />
                        <div
                            onClick={() => !isBusy && fileInputRef.current?.click()}
                            onDrop={handleDrop}
                            onDragOver={handleDragOver}
                            onDragLeave={handleDragLeave}
                            className={`
                                border-2 border-dashed rounded-lg p-6 text-center cursor-pointer
                                transition-colors duration-200
                                ${isDragOver
                                    ? "border-primary bg-primary/5"
                                    : "border-muted-foreground/25 hover:border-muted-foreground/50"
                                }
                                ${isBusy ? "opacity-50 pointer-events-none" : ""}
                            `}
                        >
                            <HiOutlineUpload className="w-8 h-8 mx-auto mb-2 text-muted-foreground" />
                            <p className="text-sm text-muted-foreground">
                                {t("backup.restore.drop")}
                            </p>
                        </div>
                        {(restoreBackup.isPending || restoreFromExisting.isPending) && (
                            <div className="flex items-center gap-2 mt-3 text-sm text-muted-foreground">
                                <Loader2 className="w-4 h-4 animate-spin" />
                                {t("backup.restore.restoring")}
                            </div>
                        )}
                    </CardContent>
                </Card>
            </div>

            {/* Settings file: copy settings between panels */}
            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <SlidersHorizontal className="w-5 h-5" />
                        {t("backup.settingsFile.title")}
                    </CardTitle>
                    <CardDescription>
                        {t("backup.settingsFile.description")}
                    </CardDescription>
                    <CardAction className="flex flex-wrap gap-2">
                        <Button variant="outline" onClick={() => exportSettings.mutate()} disabled={exportSettings.isPending}>
                            {exportSettings.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                            {t("backup.settingsFile.export")}
                        </Button>
                        <Button variant="outline" onClick={() => setImportOpen(true)} disabled={!settings}>
                            <Upload className="w-4 h-4" />
                            {t("backup.settingsFile.import")}
                        </Button>
                    </CardAction>
                </CardHeader>
            </Card>
            <ImportSettingsDialog open={importOpen} onOpenChange={setImportOpen} values={settingsValues} />

            {/* Backup History */}
            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                        <HiOutlineArchive className="w-5 h-5" />
                        {t("backup.history.title")}
                    </CardTitle>
                    <CardDescription>
                        {t("backup.history.count", { count: backups.length })}
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    {isLoading ? (
                        <div role="status" aria-busy="true" className="space-y-2">
                            {Array.from({ length: 4 }, (_, i) => (
                                <Skeleton key={i} className="h-14 w-full rounded-md" />
                            ))}
                        </div>
                    ) : backups.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                            <HiOutlineArchive className="w-12 h-12 mb-3 opacity-50" />
                            <p className="text-sm font-medium">{t("backup.history.empty")}</p>
                            <p className="text-xs mt-1">{t("backup.history.emptyHint")}</p>
                        </div>
                    ) : (
                        <div>
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>{t("backup.history.filename")}</TableHead>
                                        <TableHead>{t("backup.history.size")}</TableHead>
                                        <TableHead>{t("backup.history.created")}</TableHead>
                                        <TableHead className="text-end">{t("backup.history.actions")}</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {backups.map((backup) => (
                                        <TableRow key={backup.filename}>
                                            <TableCell className="font-mono text-sm">
                                                {backup.filename}
                                            </TableCell>
                                            <TableCell><span dir="ltr">{backup.size_human}</span></TableCell>
                                            <TableCell>{formatDateTime(backup.created_at)}</TableCell>
                                            <TableCell className="text-end">
                                                <div className="flex items-center justify-end gap-1">
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        onClick={() => handleRestoreFromExisting(backup.filename)}
                                                        disabled={isBusy}
                                                        title={t("backup.history.restoreThis")}
                                                    >
                                                        <HiOutlineRefresh className="w-4 h-4" />
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        onClick={() => handleDownload(backup.filename)}
                                                        disabled={isBusy}
                                                        title={t("backup.history.download")}
                                                    >
                                                        <HiOutlineDownload className="w-4 h-4" />
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        onClick={() => handleDelete(backup.filename)}
                                                        disabled={isBusy}
                                                        title={t("backup.delete")}
                                                        className="text-destructive hover:text-destructive"
                                                    >
                                                        <HiOutlineTrash className="w-4 h-4" />
                                                    </Button>
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        </div>
                    )}
                </CardContent>
            </Card>

            {/* Restore Upload Confirmation Dialog */}
            <Dialog open={restoreDialogOpen} onOpenChange={(open) => {
                if (!open) {
                    setRestoreDialogOpen(false)
                    setRestoreFile(null)
                    setConfirmText("")
                }
            }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <HiOutlineExclamation className="w-5 h-5 text-destructive" />
                            {t("backup.dialog.title")}
                        </DialogTitle>
                        <DialogDescription>
                            {t("backup.dialog.description")}
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-4">
                        <Alert variant="destructive">
                            <AlertDescription>
                                <Trans t={t} i18nKey="backup.dialog.replaceAll" components={{ b: <strong /> }} />
                            </AlertDescription>
                        </Alert>

                        <Alert>
                            <HiOutlineShieldCheck className="w-4 h-4" />
                            <AlertDescription>
                                {t("backup.dialog.safety")}
                            </AlertDescription>
                        </Alert>

                        {restoreFile && (
                            <div className="text-sm space-y-1 p-3 rounded-md bg-muted">
                                <div><span className="text-muted-foreground">{t("backup.dialog.file")}</span> <span dir="ltr" className="font-mono">{restoreFile.name}</span></div>
                                <div><span className="text-muted-foreground">{t("backup.dialog.size")}</span> <span dir="ltr">{formatFileSize(restoreFile.size)}</span></div>
                            </div>
                        )}

                        <div className="space-y-2">
                            <label className="text-sm font-medium">
                                <Trans t={t} i18nKey="backup.dialog.typeToConfirm" values={{ word: "RESTORE" }} components={{ word: <span className="font-mono font-bold" /> }} />
                            </label>
                            <Input
                                value={confirmText}
                                onChange={(e) => setConfirmText(e.target.value)}
                                placeholder="RESTORE"
                                autoComplete="off"
                            />
                        </div>
                    </div>

                    <DialogFooter className="gap-2 sm:gap-0">
                        <Button
                            variant="outline"
                            onClick={() => {
                                setRestoreDialogOpen(false)
                                setRestoreFile(null)
                                setConfirmText("")
                            }}
                        >
                            {t("backup.dialog.cancel")}
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={handleRestore}
                            disabled={confirmText !== "RESTORE"}
                        >
                            {t("backup.dialog.title")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Restore from Existing Confirmation Dialog */}
            <Dialog open={restoreExistingDialogOpen} onOpenChange={(open) => {
                if (!open) {
                    setRestoreExistingDialogOpen(false)
                    setRestoreExistingFilename("")
                    setConfirmExistingText("")
                }
            }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <HiOutlineExclamation className="w-5 h-5 text-destructive" />
                            {t("backup.dialog.title")}
                        </DialogTitle>
                        <DialogDescription>
                            {t("backup.dialog.description")}
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-4">
                        <Alert variant="destructive">
                            <AlertDescription>
                                <Trans t={t} i18nKey="backup.dialog.replaceAll" components={{ b: <strong /> }} />
                            </AlertDescription>
                        </Alert>

                        <Alert>
                            <HiOutlineShieldCheck className="w-4 h-4" />
                            <AlertDescription>
                                {t("backup.dialog.safety")}
                            </AlertDescription>
                        </Alert>

                        {restoreExistingFilename && (
                            <div className="text-sm space-y-1 p-3 rounded-md bg-muted">
                                <div><span className="text-muted-foreground">{t("backup.dialog.file")}</span> <span dir="ltr" className="font-mono">{restoreExistingFilename}</span></div>
                            </div>
                        )}

                        <div className="space-y-2">
                            <label className="text-sm font-medium">
                                <Trans t={t} i18nKey="backup.dialog.typeToConfirm" values={{ word: "RESTORE" }} components={{ word: <span className="font-mono font-bold" /> }} />
                            </label>
                            <Input
                                value={confirmExistingText}
                                onChange={(e) => setConfirmExistingText(e.target.value)}
                                placeholder="RESTORE"
                                autoComplete="off"
                            />
                        </div>
                    </div>

                    <DialogFooter className="gap-2 sm:gap-0">
                        <Button
                            variant="outline"
                            onClick={() => {
                                setRestoreExistingDialogOpen(false)
                                setRestoreExistingFilename("")
                                setConfirmExistingText("")
                            }}
                        >
                            {t("backup.dialog.cancel")}
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={executeRestoreFromExisting}
                            disabled={confirmExistingText !== "RESTORE"}
                        >
                            {t("backup.dialog.title")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    )
}
