import assert from 'node:assert/strict'

// rc.1 在 ui-primitives 中同时提供 Markdown 图片和悬停预览。
export function patchRemoteImages(source) {
  const image = 'function LoadedMarkdownImage({src,alt,destination,preview}){'
  const hover = 'function Preview({src,alt,loadingLabel,failedLabel}){'
  assert.equal(source.split(image).length, 2, 'Markdown 图片组件接缝必须唯一')
  assert.equal(source.split(hover).length, 2, '悬停图片组件接缝必须唯一')
  const hook = `function owndshUseImage(input) {
    const [state, setState] = react.useState()
    react.useEffect(() => {
      const abort = new AbortController()
      let media
      globalThis.__OWNDSH_NATIVE_IMAGE__(input, abort.signal).then(value => {
        if (abort.signal.aborted) { value.dispose(); return }
        media = value
        setState({ input, url: value.url })
      }, () => {
        if (!abort.signal.aborted) setState({ input, failed: true })
      })
      return () => { abort.abort(); media?.dispose() }
    }, [input])
    return state?.input === input ? state : {}
  }`
  const markdown = `function LoadedMarkdownImage(props) {
    const { url, failed } = owndshUseImage(props.src)
    if (!url) return react_jsx_runtime.jsx("span", { className: MarkdownText_module_css_default.imageAlt,
      children: (failed ? props.preview?.labels.failed : props.preview?.labels.loading) ?? props.alt })
    return react_jsx_runtime.jsx(OwnDshLoadedImage, { ...props, src: url })
  }
  function OwnDshLoadedImage({src,alt,destination,preview}){`
  const preview = `function Preview(props) {
    const { url, failed } = owndshUseImage(props.src)
    if (!url) return react_jsx_runtime.jsx("span", { className: ImagePreview_module_css_default.status,
      role: "status", children: failed ? props.failedLabel : props.loadingLabel })
    return react_jsx_runtime.jsx(OwnDshLoadedPreview, { ...props, src: url })
  }
  function OwnDshLoadedPreview({src,alt,loadingLabel,failedLabel}){`
  return source.replace(image, hook + markdown).replace(hover, preview)
}
