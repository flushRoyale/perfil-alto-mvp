// Smoke test: Hono JSX compiles under tsc (jsxImportSource hono/jsx) and vitest (oxc), and auto-escapes.
import { describe, expect, it } from 'vitest';

function Greeting(props: { name: string }) {
  return <p class="hola">Hola, {props.name}</p>;
}

describe('Hono JSX', () => {
  it('renders and escapes interpolated text', () => {
    const html = (<Greeting name={'<script>alert(1)</script>'} />).toString();
    expect(html).toBe('<p class="hola">Hola, &lt;script&gt;alert(1)&lt;/script&gt;</p>');
  });
});
