# Pigment Mural

A picture made of 650,000 grains of pigment that slowly drift apart, drawn with WebGL 2 and no libraries. Move the
pointer over it to tend the wall and the grains settle back into place. A fan re-creation of the Mural of Souls from
the series Foundation.

![Pigment Mural](preview.jpg)

Live: https://sanjar.dev/tinkering/mural/ · How it works, without code: [how-it-works.html](how-it-works.html)

## Run it

Open `index.html` in a browser that has WebGL 2. No build, no server: it works straight from disk.

- **‹ ›** or the arrow keys: the previous or next picture. The grains travel from one to the other.
- **Grid:** choose a picture. **Upload, or drop a file on the page:** use your own image.
- **Expand:** fill the screen, or show the whole picture.
- **i:** how it's built.

It opens on four pictures drawn in code. To add your own set, put a `pictures/list.js` next to `index.html`, plus one
`pictures/<id>.js` per picture; the page explains the format where it loads them. `pictures/` is git-ignored, so
pictures you aren't allowed to share stay on your machine.

## Use the wall in your own page

```html
<canvas id="c"></canvas>
<script src="pigment-wall.js"></script>
<script>
  const wall = pigmentWall(document.getElementById('c'));
  const picture = wall.picture(anyImageOrCanvas);
  wall.show(picture, { instant: true });
</script>
```

`example.html` is the smallest working page.

## Pigment Site

`site/` shows a real web page as a wall of pigment that you can click, scroll and type in. It needs Python 3 and
Chrome: run `python3 site/serve.py` and open http://localhost:8765/?url=https://example.com.
