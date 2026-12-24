import { toast } from "@/lib/toast"
import { getApiBaseUrl } from './config'

const API_BASE_URL = getApiBaseUrl()
const BASE_PATH = getApiBaseUrl()

/** Pages that work without a login, so a 401 there must not lead away. */
function onPublicPage(): boolean {
    const { pathname } = window.location
    return pathname === `${BASE_PATH}/login` || pathname === `${BASE_PATH}/setup/keep` || pathname.startsWith(`${BASE_PATH}/sub/`)
}

export interface ApiResponse<T = unknown> {
    success: boolean
    data?: T
    error?: string
    code?: string
    warning?: string
    /** Beside the data, not inside it: a success can still carry warnings.
     *  Levels match domain.Verdict, so a consumer can switch on them. */
    verdicts?: { rule: string; level: "reject" | "confirm" | "warn"; message: string; field?: string }[]
}

export interface UserInfo {
    id: number
    telegram_id: number
    username: string
    first_name: string
    last_name: string
    is_admin: boolean
    balance: number
}

export interface LoginResponse {
    user: UserInfo
    expires_at: string
}

export class ApiError extends Error {
    code?: string
    status?: number
    /** Parsed error body. Endpoints that answer 400/409 with structured detail
     *  (validation verdicts, for one) would otherwise lose it here. */
    body?: unknown

    constructor(message: string, code?: string, status?: number, body?: unknown) {
        super(message)
        this.code = code
        this.status = status
        this.body = body
        this.name = "ApiError"
    }
}

class ApiClient {
    private baseUrl: string
    private isRefreshing = false
    private refreshPromise: Promise<boolean> | null = null
    private defaultTimeoutMs = 30000

    constructor(baseUrl: string) {
        this.baseUrl = baseUrl
    }

    private async withTimeout<T>(run: (signal: AbortSignal) => Promise<T>, timeoutMs = this.defaultTimeoutMs): Promise<T> {
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), timeoutMs)
        try {
            return await run(controller.signal)
        } catch (error) {
            if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
                throw new ApiError("Request timed out", "TIMEOUT")
            }
            throw error
        } finally {
            clearTimeout(timeout)
        }
    }

    private fetchWithTimeout(url: string, options: RequestInit, timeoutMs = this.defaultTimeoutMs): Promise<Response> {
        return this.withTimeout((signal) => fetch(url, { ...options, signal }), timeoutMs)
    }

    private async parseJson<T>(response: Response): Promise<T> {
        try {
            return await response.json()
        } catch {
            throw new ApiError("Server returned invalid response", "INVALID_RESPONSE", response.status)
        }
    }

    private async request<T>(
        endpoint: string,
        options: RequestInit = {},
        skipRefresh = false,
        timeoutMs?: number
    ): Promise<ApiResponse<T>> {
        const url = `${this.baseUrl}${endpoint}`

        try {
            // Streaming endpoints send headers before the operation finishes.
            // Keep the timeout active until the entire JSON body is consumed.
            const { response, data } = await this.withTimeout(async (signal) => {
                const response = await fetch(url, {
                    ...options,
                    credentials: "include", // Include cookies
                    headers: {
                        "Content-Type": "application/json",
                        ...options.headers,
                    },
                    signal,
                })
                // 204 is a success with nothing in it.
                const data = response.status === 204 ? { success: true } : await this.parseJson<ApiResponse<T>>(response)
                return { response, data }
            }, timeoutMs)

            if (!response.ok) {
                // Handle token expiration (but skip if this is already a refresh attempt)
                if (response.status === 401 && !skipRefresh) {
                    // Try to refresh token
                    const refreshed = await this.refreshToken()
                    if (refreshed) {
                        // Retry the original request with skipRefresh=true to avoid infinite loop
                        return this.request<T>(endpoint, options, true, timeoutMs)
                    } else {
                        // Refresh failed, redirect to login (skip for public pages like /sub/)
                        if (typeof window !== "undefined" && !onPublicPage()) {
                            window.location.href = `${BASE_PATH}/login`
                            // Return a pending promise to prevent further errors while redirecting
                            return new Promise(() => { })
                        }
                    }
                }
                if (response.status === 503) {
                    const body = await response.clone().json().catch(() => null)
                    if (body && body.code === "MAINTENANCE") {
                        const msg = body?.error?.message || "Service maintenance in progress"
                        toast.warning(msg)
                        throw new ApiError(msg, "MAINTENANCE", 503)
                    }
                }
                throw new ApiError(data.error || `HTTP error ${response.status}`, data.code, response.status, data)
            }

            return data
        } catch (error) {
            if (error instanceof ApiError) {
                throw error
            }
            const message = error instanceof Error ? error.message : "Network error"
            throw new Error(message, { cause: error })
        }
    }

    async get<T>(endpoint: string, timeoutMs?: number): Promise<ApiResponse<T>> {
        return this.request<T>(endpoint, { method: "GET" }, false, timeoutMs)
    }

    /** timeoutMs overrides the 30s default — for endpoints that legitimately
     * take longer, such as an outbound test with a throughput measurement. */
    async post<T>(endpoint: string, body?: unknown, timeoutMs?: number): Promise<ApiResponse<T>> {
        return this.request<T>(endpoint, {
            method: "POST",
            body: body ? JSON.stringify(body) : undefined,
        }, false, timeoutMs)
    }

    async put<T>(endpoint: string, body?: unknown, timeoutMs?: number): Promise<ApiResponse<T>> {
        return this.request<T>(endpoint, {
            method: "PUT",
            body: body ? JSON.stringify(body) : undefined,
        }, false, timeoutMs)
    }

    async patch<T>(endpoint: string, body?: unknown, timeoutMs?: number): Promise<ApiResponse<T>> {
        return this.request<T>(endpoint, {
            method: "PATCH",
            body: body ? JSON.stringify(body) : undefined,
        }, false, timeoutMs)
    }

    async delete<T>(endpoint: string, body?: unknown, timeoutMs?: number): Promise<ApiResponse<T>> {
        return this.request<T>(endpoint, {
            method: "DELETE",
            body: body ? JSON.stringify(body) : undefined,
        }, false, timeoutMs)
    }

    // Raw request that returns the full JSON response including meta fields
    async getRaw<T = unknown>(endpoint: string): Promise<T> {
        const url = `${this.baseUrl}${endpoint}`

        const doFetch = async (skipRefresh = false): Promise<T> => {
            const response = await this.fetchWithTimeout(url, {
                method: "GET",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
            })

            if (!response.ok && response.status === 401 && !skipRefresh) {
                const refreshed = await this.refreshToken()
                if (refreshed) return doFetch(true)
                if (typeof window !== "undefined" && !onPublicPage()) {
                    window.location.href = `${BASE_PATH}/login`
                    return new Promise(() => {})
                }
            }

            if (!response.ok) {
                if (response.status === 503) {
                    const body = await response.clone().json().catch(() => null)
                    if (body && body.code === "MAINTENANCE") {
                        const msg = body?.error?.message || "Service maintenance in progress"
                        toast.warning(msg)
                        throw new ApiError(msg, "MAINTENANCE", 503)
                    }
                }
                const data = await this.parseJson<ApiResponse>(response)
                throw new ApiError(data.error || `HTTP error ${response.status}`, data.code, response.status, data)
            }

            return this.parseJson<T>(response)
        }

        return doFetch()
    }

    async postForm<T>(endpoint: string, formData: FormData): Promise<ApiResponse<T>> {
        const url = `${this.baseUrl}${endpoint}`

        try {
            const response = await this.fetchWithTimeout(url, {
                method: "POST",
                credentials: "include",
                body: formData,
                // Don't set Content-Type - browser will set it with boundary
            })

            const data: ApiResponse<T> = await this.parseJson<ApiResponse<T>>(response)

            if (!response.ok) {
                if (response.status === 401) {
                    const refreshed = await this.refreshToken()
                    if (refreshed) {
                        // Retry with fresh token
                        const retryResponse = await this.fetchWithTimeout(url, {
                            method: "POST",
                            credentials: "include",
                            body: formData,
                        })
                        return this.parseJson<ApiResponse<T>>(retryResponse)
                    } else {
                        // Refresh failed, redirect to login (skip for public pages like /sub/)
                        if (typeof window !== "undefined" && !onPublicPage()) {
                            window.location.href = `${BASE_PATH}/login`
                            // Return a pending promise to prevent further errors while redirecting
                            return new Promise(() => { })
                        }
                    }
                }
                throw new ApiError(data.error || `HTTP error ${response.status}`, data.code, response.status, data)
            }

            return data
        } catch (error) {
            if (error instanceof ApiError) {
                throw error
            }
            const message = error instanceof Error ? error.message : "Network error"
            throw new Error(message, { cause: error })
        }
    }

    // putRaw sends a raw binary body (e.g. an uploaded file) and returns the
    // parsed JSON directly. Mirrors getRaw's 401-refresh handling.
    async putRaw<T = unknown>(endpoint: string, body: BodyInit): Promise<T> {
        const url = `${this.baseUrl}${endpoint}`

        const doFetch = async (skipRefresh = false): Promise<T> => {
            const response = await this.fetchWithTimeout(url, {
                method: "PUT",
                credentials: "include",
                headers: { "Content-Type": "application/octet-stream" },
                body,
            }, 120000)

            if (!response.ok && response.status === 401 && !skipRefresh) {
                const refreshed = await this.refreshToken()
                if (refreshed) return doFetch(true)
                if (typeof window !== "undefined" && !onPublicPage()) {
                    window.location.href = `${BASE_PATH}/login`
                    return new Promise(() => {})
                }
            }

            if (!response.ok) {
                const data = await this.parseJson<ApiResponse>(response)
                throw new ApiError(data.error || `HTTP error ${response.status}`, data.code, response.status, data)
            }

            return this.parseJson<T>(response)
        }

        return doFetch()
    }

    // Auth-specific methods
    async login(username: string, password: string, rememberMe?: boolean): Promise<ApiResponse<LoginResponse>> {
        const response = await this.post<LoginResponse>("/api/v1/auth/admin-login", {
            username,
            password,
            remember_me: rememberMe,
        })
        return response
    }

    async logout(): Promise<void> {
        try {
            await this.post("/api/v1/auth/logout")
        } catch {
            // Ignore logout errors
        }
    }

    async getCurrentUser(): Promise<ApiResponse<UserInfo>> {
        return this.get<UserInfo>("/api/v1/auth/me")
    }

    /** False when the panel says no. Throws when no answer came, which is no reason to log in again. */
    private async refreshToken(): Promise<boolean> {
        // If already refreshing, all callers wait on the same promise
        if (this.refreshPromise) {
            return this.refreshPromise
        }

        this.isRefreshing = true
        this.refreshPromise = (async () => {
            try {
                const response = await this.fetchWithTimeout(`${this.baseUrl}/api/v1/auth/refresh`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                }, 10000)
                if (!response.ok && response.status !== 401) throw new ApiError(`HTTP error ${response.status}`, undefined, response.status)
                return response.ok
            } finally {
                this.isRefreshing = false
                this.refreshPromise = null
            }
        })()

        return this.refreshPromise
    }
}

export const api = new ApiClient(API_BASE_URL)

// Helper function to handle API errors with toast
export async function apiWithToast<T>(
    promise: Promise<ApiResponse<T>>,
    options?: {
        loading?: string
        success?: string
        error?: string
    }
): Promise<T | null> {
    const { loading = "Loading...", success, error } = options || {}

    let loadingToastId: string | number | undefined
    try {
        if (loading) {
            loadingToastId = toast.loading(loading)
        }
        const response = await promise

        if (loadingToastId) {
            toast.dismiss(loadingToastId)
        }

        if (response.success && response.data) {
            if (success) toast.success(success)
            return response.data
        } else {
            throw new Error(response.error || "Request failed")
        }
    } catch (err) {
        if (loadingToastId) {
            toast.dismiss(loadingToastId)
        }
        const message = err instanceof Error ? err.message : "An error occurred"
        toast.error(error || message)
        return null
    }
}
