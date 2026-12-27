declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(el: HTMLElement, url: string, opts?: object)
    scaleViewport: boolean
    background: string
    focus(): void
    disconnect(): void
    sendCtrlAltDel(): void
  }
}
