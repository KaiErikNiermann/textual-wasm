# Playground

Write a Textual app in the editor and run it in your browser, with nothing to install. **Run** (or Ctrl+Enter) starts it in a fresh Python interpreter, and **Copy link** gives you a URL that opens the same program for anyone you send it to.

```{raw} html
<iframe class="demo-frame" data-size="tall" src="playground/" title="The Textual playground: an editor and a running app" allow="clipboard-write" loading="lazy"></iframe>
```

:::{note}
The first run downloads a CPython interpreter (~10 MB, then cached by your browser), so it takes a few seconds. Later runs start from the cache.
:::

## Writing a program

Write an ordinary Textual app. The usual ending works unchanged:

```python
if __name__ == "__main__":
    MyApp().run()
```

The playground runs the program as `__main__`, catches the `run()` call, and starts that app in the browser. A program that never calls `run()` works too: the playground starts the last `App` instance it defines, or else the last `App` subclass.

Put styles in the class's `CSS` string. The program is a single file, so `CSS_PATH` has nothing to point at. The **Start from** picker has three programs to begin from. Picking one replaces the editor's contents, and Ctrl+Z brings yours back.

If the program has no app, fails to parse or raises before it starts, the terminal shows the traceback in place of the app.

## Adding packages

A program can use packages from PyPI. **Packages** opens a list of what the program installs: type a name and press **Add**, and the playground writes it into the program as an [inline script metadata](https://peps.python.org/pep-0723/) block, the standard way a single-file Python script says what it needs:

```python
# /// script
# dependencies = ["humanize==4.12.3"]
# ///
import humanize
```

A name typed alone is pinned to its current release on PyPI, so a link you share installs the same version later. You can also write the block by hand, with any version specifier (`humanize>=4`) and extras (`rich[jupyter]`). **Run** installs the packages with micropip before the program starts, from PyPI and from the packages Pyodide builds. That covers pure-Python packages and the compiled ones Pyodide ships, such as NumPy; anything else fails with a message naming the package.

The packages travel with the program, inside the link. When a link you open installs packages, the playground lists them, each linked to its page on PyPI, and waits for **Install and run** before downloading anything. A program you type yourself runs without asking.

The playground refuses, before downloading anything, a dependency that is not a plain package name with versions: a URL (`pkg @ https://…`), a wheel file name, an environment marker or a pip option. It also refuses one that would need a different version of a package the playground itself runs on (Textual, Rich and their dependencies), and more than 10 dependencies.

## Sharing

The program is stored in the URL itself: the address bar is updated as you type, and **Copy link** copies it. There is no server and no account, and nothing is saved anywhere except in the link and in your browser's copy of your last draft.

The link looks like `…/playground/#v2.wxOOJJ3M…`. After `v2.` comes the source, compressed with raw DEFLATE and base64url-encoded. It sits in the URL fragment (after the `#`), which browsers never send to the server, so a shared program stays out of every access log. The compressor starts from a fixed 32 KB dictionary of code that Textual programs tend to repeat (imports, `compose`, `CSS` blocks, `on_mount`), trained on the examples in Textual's documentation, so a program can refer back to it instead of spelling it out. On programs that dictionary was not trained on (the starters, Textual's `examples/` and this repository's example apps), links came out a median 48% shorter than without it for programs under 1.5 KB (31-60%), 25% shorter for 1.5-5 KB (7-40%), and 11-16% shorter past 5 KB. The counter starter's link is about 450 characters. Links that start with `v1.` were written before the dictionary and still open. Past about 8,000 characters the page warns you, because some chat apps cut long links short.

## Limits

- **Packages have to install in Pyodide**: pure-Python wheels from PyPI, or packages Pyodide builds. A program cannot replace the versions of Textual, Rich and their dependencies that the playground runs on. {doc}`library-support` lists Textual add-ons known to work in a build.
- **Everything in {doc}`limitations` applies**, because this is the same runtime as every other build. There are no threads, so `@work(thread=True)` fails. Blocking calls freeze the tab.
- **The app runs in a sandboxed frame.** A link can hold anyone's code, and Python in Pyodide can call JavaScript, so the frame gets an opaque origin: it cannot read this site's storage or cookies, or anything another site on the same host keeps. Code that uses `js` still works, but only inside that frame. The runner refuses to run a program anywhere else, so a link straight to `playground/runner/` shows a refusal rather than the program.
- **Packages are code from someone else.** Installing one runs it inside the same frame, with the same limits as the program: it gets no more access than the code that imports it. What installing adds is network traffic: your browser downloads the packages from PyPI (`pypi.org`, `files.pythonhosted.org`) and Pyodide's CDN (`cdn.jsdelivr.net`), which see your IP address as they do for any download. Check the names before **Install and run**: a misspelt name can be someone else's package.
- **The frame can reach only PyPI and Pyodide's CDN.** The runner page carries a Content Security Policy, so the program and every package it installs can request, and load scripts from, only those hosts and the playground itself. Anything else is blocked by the browser: `fetch`, `pyfetch`, XHR, WebSockets, script, style, image and frame elements, workers from `blob:` URLs, micropip installs from a URL, and `eval`. Removing the policy's element from the page does not lift it. A program can still open a link in a new tab (Textual's `open_url`), and a tab opened that way is outside the playground and its policy.
- **The frame cannot be swapped for another page.** If a program loads another page into its frame, the browser blocks it or the playground replaces the frame and says the program left the runner.

The source is in [`playground/`](https://github.com/KaiErikNiermann/textual-wasm/tree/main/playground). The runner is an ordinary `textual-wasm build` whose app reads its program from the frame's URL, so nothing in the runtime is special-cased for it.
