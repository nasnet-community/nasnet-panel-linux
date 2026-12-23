import { Spinner } from "@nasnet-community/ui"

/** For the moment before there is anything to draw. */
export function PageSpinner() {
    return (
        <div className="flex min-h-screen items-center justify-center bg-background">
            <Spinner />
        </div>
    )
}
