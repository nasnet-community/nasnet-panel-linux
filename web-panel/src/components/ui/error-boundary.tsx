import React from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { LoadFailed } from "@/components/ui/load-failed"
import { errorLogger } from "@/lib/error-logger"
import { isLoadError } from "@/lib/page-load"
import i18n from "@/i18n"

interface ErrorBoundaryProps {
    children: React.ReactNode
    fallback?: React.ReactNode
}

interface ErrorBoundaryState {
    hasError: boolean
    error: Error | null
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
    constructor(props: ErrorBoundaryProps) {
        super(props)
        this.state = { hasError: false, error: null }
    }

    static getDerivedStateFromError(error: Error): ErrorBoundaryState {
        return { hasError: true, error }
    }

    componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
        errorLogger.log({
            type: "react",
            message: error.message,
            stack: error.stack,
            context: { componentStack: errorInfo.componentStack },
        })
    }

    render() {
        if (this.state.hasError) {
            // "Try again" can't help there: React and Chrome both keep a failed import.
            if (isLoadError(this.state.error)) return <LoadFailed />
            if (this.props.fallback) return this.props.fallback

            return (
                <Card className="m-4 border-red-500/20">
                    <CardContent className="flex flex-col items-center justify-center py-12 space-y-4">
                        <div className="w-16 h-16 rounded-full bg-red-500/10 flex items-center justify-center">
                            <svg className="w-8 h-8 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                            </svg>
                        </div>
                        <div className="text-center space-y-2">
                            <h3 className="text-lg font-semibold">{i18n.t("common:error.title")}</h3>
                            <p className="text-sm text-muted-foreground max-w-md">
                                {this.state.error?.message || i18n.t("common:error.unexpected")}
                            </p>
                        </div>
                        <Button
                            variant="outline"
                            onClick={() => this.setState({ hasError: false, error: null })}
                        >
                            {i18n.t("common:error.tryAgainTitle")}
                        </Button>
                    </CardContent>
                </Card>
            )
        }

        return this.props.children
    }
}
