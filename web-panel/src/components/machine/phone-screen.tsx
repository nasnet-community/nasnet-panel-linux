import { Lock, Wifi, X } from "lucide-react"

/** Top of a phone with its list of Wi-Fi networks, for the `screen` of a router drawing. */
export function PhoneScreen({ heading, networks, hidden }: { heading: string; networks: string[]; hidden?: boolean }) {
    return (
        <div className="mc-phone" aria-hidden="true">
            <i />
            <p>{heading}</p>
            {networks.map((network, i) => (
                <div key={i} data-first={hidden ? "hidden" : "shown"}>
                    {hidden ? <X size={16} /> : <Wifi size={16} />}
                    <b title={network}>{network}</b>
                    {!hidden && <Lock size={13} />}
                </div>
            ))}
            {[82, 58, 96].slice(networks.length - 1).map((w) => <div key={w}><i style={{ width: w, marginInlineStart: 24 }} /></div>)}
        </div>
    )
}
