import { Element, Muser, RootRenderer } from 'muser'
import QRCode from 'qrcode'

const width = 380
const quietZone = 2

class Invitation extends Element<{ link: string }> {
  override render() {
    return new RootRenderer((canvas) => {
      const { data, size } = QRCode.create(this.props.link).modules
      const context = canvas.getContext('2d')!
      // Sample whole modules. Antialiased edges affect scanners and scaled previews.
      const scale = width / (size + 2 * quietZone)
      const symbols = Array.from({ length: width }, (_, i) =>
        Math.floor((i - quietZone * scale) / scale),
      )
      const image = context.createImageData(width, width)
      image.data.fill(255)
      for (const [y, row] of symbols.entries()) {
        if (row < 0 || row >= size) continue
        for (const [x, col] of symbols.entries()) {
          if (col < 0 || col >= size || !data[row * size + col]) continue
          const offset = 4 * (y * width + x)
          image.data.fill(0, offset, offset + 3)
        }
      }
      context.putImageData(image, 0, 0)
    })
  }
}

// A single exportable bitmap for all display densities. The text link is always available.
export function drawInvite(link: string, canvas = document.createElement('canvas')) {
  const app = new Muser([new Invitation({ canvas, width, height: width, pixelRatio: 1 })])
  try {
    app.render({ link })
    return canvas.toDataURL()
  } catch {
    return ''
  } finally {
    app.destroy()
  }
}
