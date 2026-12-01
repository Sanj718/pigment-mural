# Pigment Mural

A picture made of 650,000 grains of pigment that slowly drift apart, drawn with WebGL 2 and no libraries. Move the
pointer over it to tend the wall and the grains settle back into place. A fan re-creation of the Mural of Souls from
the series Foundation.

![Pigment Mural](preview.jpg)

**TL;DR:** The picture is 650,000 tiny dots that each know their home spot, an invisible river pushes them around, your mouse calms it, and the graphics card works out where every dot is, from scratch, 60 times a second.

Live: https://sanjar.dev/tinkering/mural/ · How it works, without code: [how-it-works.html](how-it-works.html)

## Run it

Open `index.html` in a browser that has WebGL 2. No build, no server: it works straight from disk.

- **‹ ›** or the arrow keys: the previous or next picture. The grains travel from one to the other.
- **Grid:** choose a picture. **Upload, or drop a file on the page:** use your own image.
- **Expand:** fill the screen, or show the whole picture.
- **i:** how it's built.

The pictures are in `pictures/`: `list.js` names them (with a thumbnail each), and each `<id>.js` holds one full
picture, loaded the first time it's chosen. Without `pictures/` the wall shows four pictures drawn in code instead.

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

## Credits

The pictures are paintings by Henry Fong and artwork and frames from *Foundation*
(Apple TV+). All credit to them; this is a fan tribute, made for fun.
