'use strict';

/**
 * Unit tests for compiler.js — multi-language execution engine.
 *
 * These tests bypass HTTP and call compileAndRun() directly.
 * All language toolchains must be available on PATH:
 *   Java       → javac, java
 *   Python     → python3
 *   C          → gcc
 *   C++        → g++
 *   JavaScript → node
 *   TypeScript → tsc, node
 *
 * ─── Java (original suite — unchanged) ────────────────────────────────────
 *  1.  Hello World — successful compilation and execution
 *  2.  Syntax error — javac error messages returned
 *  3.  Runtime exception — stderr captured
 *  4.  Infinite loop — timeout after ≤5 s
 *  5.  StackOverflow — deep recursion caught
 *  6.  Scanner stdin — reads from stdin
 *  7.  Multi-class file — package-private classes
 *  8.  Arithmetic output — correct values
 *  9.  Empty source — validation rejection
 * 10.  No class found — validation rejection
 * 11.  Null input — validation rejection
 * 12.  Output-flood guard — output bounded
 * ─── Python ────────────────────────────────────────────────────────────────
 * 13. Hello World
 * 14. Syntax error in Python
 * 15. Runtime error (ZeroDivisionError)
 * 16. Infinite loop — timeout
 * 17. stdin → input() reads correctly
 * ─── C ──────────────────────────────────────────────────────────────────────
 * 18. Hello World
 * 19. Compile error (missing semicolon)
 * 20. Runtime error (segfault / abort)
 * 21. Infinite loop — timeout
 * 22. stdin → scanf reads correctly
 * ─── C++ ────────────────────────────────────────────────────────────────────
 * 23. Hello World
 * 24. Compile error (bad syntax)
 * 25. Runtime error (out-of-bounds via std::vector::at)
 * 26. Infinite loop — timeout
 * 27. stdin → cin reads correctly
 * ─── JavaScript ─────────────────────────────────────────────────────────────
 * 28. Hello World — successful execution
 * 29. Syntax error — Node surfaces it as a runtime error
 * 30. Infinite loop — timeout
 * ─── TypeScript ─────────────────────────────────────────────────────────────
 * 31. Hello World — tsc compiles then runs successfully
 * 32. Type error — tsc rejects it at compile stage
 * 33. Syntax error — tsc rejects it at compile stage
 * 34. Infinite loop — timeout during execution
 * ─── C strictWarnings (-Wall) ───────────────────────────────────────────────
 * 35. Clean C + strictWarnings:true → compiles and runs, no warnings
 * 36. Unused variable + strictWarnings:true → runs successfully, warning in error field
 * 37. Unused variable + strictWarnings:false → runs successfully, no warning output
 * ─── C++ strictWarnings (-Wall) ─────────────────────────────────────────────
 * 38. Clean C++ + strictWarnings:true → compiles and runs, no warnings
 * 39. Unused variable + strictWarnings:true → runs successfully, warning in error field
 * 40. Unused variable + strictWarnings:false → runs successfully, no warning output
 * ─── extractClassName() helpers ────────────────────────────────────────────
 */

const { compileAndRun, compileAndRunFile, extractClassName, detectLanguage } = require('../../src/compiler');

// ═════════════════════════════════════════════════════════════════════════════
// extractClassName()
// ═════════════════════════════════════════════════════════════════════════════

describe('extractClassName()', () => {
  test('returns name from `public class Foo`', () => {
    expect(extractClassName('public class HelloWorld {}')).toBe('HelloWorld');
  });

  test('returns name when no public class but main() present', () => {
    const src = `
      class Runner {
        public static void main(String[] args) {}
      }
    `;
    expect(extractClassName(src)).toBe('Runner');
  });

  test('returns name of first class when no main()', () => {
    expect(extractClassName('class Foo {} class Bar {}')).toBe('Foo');
  });

  test('returns null when no class keyword exists', () => {
    expect(extractClassName('int x = 5;')).toBeNull();
  });

  test('returns null for empty string', () => {
    expect(extractClassName('')).toBeNull();
  });

  test('handles underscores and dollar signs in class names', () => {
    expect(extractClassName('public class My_Class$2 {}')).toBe('My_Class$2');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// JAVA
// ═════════════════════════════════════════════════════════════════════════════

describe('Java — compileAndRun()', () => {

  test('1. compiles and runs Hello World successfully', async () => {
    const result = await compileAndRun(`
      public class HelloWorld {
          public static void main(String[] args) {
              System.out.println("Hello, World!");
          }
      }
    `);
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello, World!');
    expect(result.error).toBe('');
    expect(result.stage).toBe('execution');
  });

  test('2. returns compilation error for syntax mistake', async () => {
    const result = await compileAndRun(`
      public class SyntaxError {
          public static void main(String[] args) {
              System.out.println("missing semicolon")
          }
      }
    `);
    expect(result.success).toBe(false);
    expect(result.stage).toBe('compilation');
    expect(result.error).toMatch(/error/i);
    expect(result.error).not.toMatch(/compiler_java_/);
  });

  test('3. captures runtime exception in stderr', async () => {
    const result = await compileAndRun(`
      public class RuntimeErr {
          public static void main(String[] args) {
              int[] arr = new int[3];
              System.out.println(arr[10]);
          }
      }
    `);
    expect(result.success).toBe(false);
    expect(result.stage).toBe('execution');
    expect(result.error).toMatch(/ArrayIndexOutOfBoundsException/i);
  });

  test('4. kills infinite loop and returns timeout error', async () => {
    const start  = Date.now();
    const result = await compileAndRun(`
      public class InfiniteLoop {
          public static void main(String[] args) {
              while (true) {}
          }
      }
    `);
    expect(result.success).toBe(false);
    expect(result.stage).toBe('timeout');
    expect(result.error).toMatch(/timed out/i);
    expect(Date.now() - start).toBeLessThan(10_000);
  }, 20_000);

  test('5. captures StackOverflowError', async () => {
    const result = await compileAndRun(`
      public class DeepRecursion {
          public static void recurse() { recurse(); }
          public static void main(String[] args) { recurse(); }
      }
    `);
    expect(result.success).toBe(false);
    expect(result.stage).toBe('execution');
    expect(result.error).toMatch(/StackOverflowError/i);
  });

  test('6. reads from stdin and prints correct output', async () => {
    const result = await compileAndRun(
      `import java.util.Scanner;
      public class EchoName {
          public static void main(String[] args) {
              Scanner sc = new Scanner(System.in);
              String name = sc.nextLine();
              System.out.println("Hello, " + name + "!");
          }
      }`,
      'Alice'
    );
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello, Alice!');
  });

  test('7. compiles file with multiple package-private classes', async () => {
    const result = await compileAndRun(`
      class Helper {
          static String greet(String name) { return "Hi " + name; }
      }
      public class MultiClass {
          public static void main(String[] args) {
              System.out.println(Helper.greet("World"));
          }
      }
    `);
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hi World');
  });

  test('8. computes and prints correct arithmetic result', async () => {
    const result = await compileAndRun(`
      public class Arithmetic {
          public static void main(String[] args) {
              int a = 17, b = 5;
              System.out.println(a + " + " + b + " = " + (a + b));
              System.out.println(a + " * " + b + " = " + (a * b));
          }
      }
    `);
    expect(result.success).toBe(true);
    expect(result.output).toContain('17 + 5 = 22');
    expect(result.output).toContain('17 * 5 = 85');
  });

  test('9. rejects empty source code', async () => {
    const result = await compileAndRun('   ');
    expect(result.success).toBe(false);
    expect(result.stage).toBe('validation');
    expect(result.error).toMatch(/empty/i);
  });

  test('10. rejects source with no class definition', async () => {
    const result = await compileAndRun('int x = 5 + 3;');
    expect(result.success).toBe(false);
    // With the new "fallback to Main.java" rule, invalid source is now
    // passed to javac instead of being rejected early, so the error
    // stage changes from 'validation' to 'compilation'.
    expect(result.stage).toBe('compilation');
  });

  test('11. rejects null source code', async () => {
    const result = await compileAndRun(null);
    expect(result.success).toBe(false);
    expect(result.stage).toBe('validation');
  });

  test('12. terminates output-flooding program within bounds', async () => {
    const result = await compileAndRun(`
      public class OutputFlood {
          public static void main(String[] args) {
              String line = "A".repeat(200);
              for (int i = 0; i < 100_000; i++) System.out.println(line);
          }
      }
    `);
    expect(result.output.length).toBeLessThanOrEqual(110_000);
  }, 20_000);
});

// ═════════════════════════════════════════════════════════════════════════════
// PYTHON
// ═════════════════════════════════════════════════════════════════════════════

describe('Python — compileAndRun()', () => {

  test('13. runs Hello World successfully', async () => {
    const result = await compileAndRun(
      'print("Hello, World!")',
      '',
      'python'
    );
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello, World!');
    expect(result.stage).toBe('execution');
  });

  test('14. reports syntax error', async () => {
    const result = await compileAndRun(
      'def foo(\n  print("bad")',
      '',
      'python'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('execution'); // Python surfaces syntax errors at runtime
    expect(result.error).toMatch(/SyntaxError/i);
  });

  test('15. captures ZeroDivisionError', async () => {
    const result = await compileAndRun(
      'x = 1 / 0',
      '',
      'python'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('execution');
    expect(result.error).toMatch(/ZeroDivisionError/i);
  });

  test('16. kills Python infinite loop (timeout)', async () => {
    const start  = Date.now();
    const result = await compileAndRun(
      'while True: pass',
      '',
      'python'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('timeout');
    expect(result.error).toMatch(/timed out/i);
    expect(Date.now() - start).toBeLessThan(10_000);
  }, 20_000);

  test('17. reads from stdin via input()', async () => {
    const result = await compileAndRun(
      'name = input()\nprint(f"Hello, {name}!")',
      'Bob',
      'python'
    );
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello, Bob!');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// C
// ═════════════════════════════════════════════════════════════════════════════

describe('C — compileAndRun()', () => {

  test('18. compiles and runs Hello World successfully', async () => {
    const result = await compileAndRun(
      '#include <stdio.h>\nint main() { printf("Hello, World!\\n"); return 0; }',
      '',
      'c'
    );
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello, World!');
    expect(result.stage).toBe('execution');
  });

  test('19. returns compilation error for missing semicolon', async () => {
    const result = await compileAndRun(
      '#include <stdio.h>\nint main() { printf("oops") return 0; }',
      '',
      'c'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('compilation');
    expect(result.error).toMatch(/error/i);
    // Temp path must not leak
    expect(result.error).not.toMatch(/compiler_c_/);
  });

  test('20. captures non-zero exit on abort / assertion failure', async () => {
    const result = await compileAndRun(
      '#include <assert.h>\nint main() { assert(0); return 0; }',
      '',
      'c'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('execution');
  });

  test('21. kills C infinite loop (timeout)', async () => {
    const start  = Date.now();
    const result = await compileAndRun(
      '#include <stdio.h>\nint main() { while(1) {} return 0; }',
      '',
      'c'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('timeout');
    expect(result.error).toMatch(/timed out/i);
    expect(Date.now() - start).toBeLessThan(10_000);
  }, 20_000);

  test('22. reads from stdin via scanf', async () => {
    const result = await compileAndRun(
      '#include <stdio.h>\nint main() { int n; scanf("%d", &n); printf("Square: %d\\n", n*n); return 0; }',
      '9',
      'c'
    );
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Square: 81');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// C++
// ═════════════════════════════════════════════════════════════════════════════

describe('C++ — compileAndRun()', () => {

  test('23. compiles and runs Hello World successfully', async () => {
    const result = await compileAndRun(
      '#include <iostream>\nint main() { std::cout << "Hello, World!" << std::endl; return 0; }',
      '',
      'cpp'
    );
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello, World!');
    expect(result.stage).toBe('execution');
  });

  test('24. returns compilation error for undeclared variable', async () => {
    const result = await compileAndRun(
      '#include <iostream>\nint main() { std::cout << undeclared; return 0; }',
      '',
      'cpp'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('compilation');
    expect(result.error).toMatch(/error/i);
    expect(result.error).not.toMatch(/compiler_cpp_/);
  });

  test('25. captures std::out_of_range (vector::at)', async () => {
    const result = await compileAndRun(
      '#include <iostream>\n#include <vector>\nint main() { std::vector<int> v = {1,2,3}; std::cout << v.at(99); return 0; }',
      '',
      'cpp'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('execution');
    expect(result.error).toMatch(/out_of_range|terminate|abort/i);
  });

  test('26. kills C++ infinite loop (timeout)', async () => {
    const start  = Date.now();
    const result = await compileAndRun(
      '#include <iostream>\nint main() { while(true) {} return 0; }',
      '',
      'cpp'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('timeout');
    expect(result.error).toMatch(/timed out/i);
    expect(Date.now() - start).toBeLessThan(10_000);
  }, 20_000);

  test('27. reads from stdin via cin', async () => {
    const result = await compileAndRun(
      '#include <iostream>\n#include <string>\nint main() { std::string s; std::cin >> s; std::cout << "Hi, " << s << "!" << std::endl; return 0; }',
      'Carol',
      'cpp'
    );
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hi, Carol!');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// JAVASCRIPT
// ═════════════════════════════════════════════════════════════════════════════

describe('JavaScript — compileAndRun()', () => {

  test('28. runs Hello World successfully', async () => {
    const result = await compileAndRun(
      'console.log("Hello, World!");',
      '',
      'javascript'
    );
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello, World!');
    expect(result.stage).toBe('execution');
  });

  test('29. reports syntax error in stderr', async () => {
    // Malformed JS: function declaration with unclosed parameter list
    const result = await compileAndRun(
      'function bad( { console.log("oops"); }',
      '',
      'javascript'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('execution'); // Node surfaces parse errors at startup
    expect(result.error).toMatch(/SyntaxError/i);
  });

  test('30. kills JavaScript infinite loop (timeout)', async () => {
    const start  = Date.now();
    const result = await compileAndRun(
      'while(true) {}',
      '',
      'javascript'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('timeout');
    expect(result.error).toMatch(/timed out/i);
    expect(Date.now() - start).toBeLessThan(10_000);
  }, 20_000);
});

// ═════════════════════════════════════════════════════════════════════════════
// TYPESCRIPT
// ═════════════════════════════════════════════════════════════════════════════

describe('TypeScript — compileAndRun()', () => {

  test('31. compiles and runs typed Hello World successfully', async () => {
    const result = await compileAndRun(
      'const msg: string = "Hello, World!";\nconsole.log(msg);',
      '',
      'typescript'
    );
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello, World!');
    expect(result.stage).toBe('execution');
  });

  test('32. tsc rejects type error at compile stage', async () => {
    // Assigning a string literal to a number-typed variable
    const result = await compileAndRun(
      'const x: number = "hello";',
      '',
      'typescript'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('compilation');
    expect(result.error).toMatch(/error/i);
  });

  test('33. tsc rejects syntax error at compile stage', async () => {
    const result = await compileAndRun(
      'const msg: string = ;',
      '',
      'typescript'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('compilation');
    expect(result.error).toMatch(/error/i);
  });

  test('34. kills TypeScript infinite loop (timeout)', async () => {
    const start  = Date.now();
    const result = await compileAndRun(
      'while(true) {}',
      '',
      'typescript'
    );
    expect(result.success).toBe(false);
    expect(result.stage).toBe('timeout');
    expect(result.error).toMatch(/timed out/i);
    expect(Date.now() - start).toBeLessThan(15_000); // tsc compile + 5 s run
  }, 30_000);
});

// ═════════════════════════════════════════════════════════════════════════════
// C — Strict Warnings (-Wall)
// ═════════════════════════════════════════════════════════════════════════════

describe('C — strictWarnings (-Wall)', () => {

  const cleanC      = '#include <stdio.h>\nint main() { printf("Hello\\n"); return 0; }';
  // An unused local variable triggers -Wunused-variable when -Wall is active
  const unusedVarC  = '#include <stdio.h>\nint main() { int x; printf("Hello\\n"); return 0; }';

  test('35. clean C compiles, runs, and emits no warnings with strictWarnings:true', async () => {
    const result = await compileAndRun(cleanC, '', 'c', { strictWarnings: true });
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello');
    expect(result.stage).toBe('execution');
    expect(result.error).toBe('');
  });

  test('36. unused variable shows warning in error field but still runs with strictWarnings:true', async () => {
    const result = await compileAndRun(unusedVarC, '', 'c', { strictWarnings: true });
    expect(result.success).toBe(true);
    expect(result.stage).toBe('execution');
    expect(result.output.trim()).toBe('Hello');
    // Warning text surfaced via -Wall (unused variable warning)
    expect(result.error).toMatch(/unused/i);
  });

  test('37. same unused variable produces no warning with strictWarnings:false', async () => {
    const result = await compileAndRun(unusedVarC, '', 'c', { strictWarnings: false });
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello');
    expect(result.stage).toBe('execution');
    expect(result.error).toBe('');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// C++ — Strict Warnings (-Wall)
// ═════════════════════════════════════════════════════════════════════════════

describe('C++ — strictWarnings (-Wall)', () => {

  const cleanCpp     = '#include <iostream>\nint main() { std::cout << "Hello" << std::endl; return 0; }';
  // An unused local variable triggers -Wunused-variable when -Wall is active
  const unusedVarCpp = '#include <iostream>\nint main() { int x; std::cout << "Hello" << std::endl; return 0; }';

  test('38. clean C++ compiles, runs, and emits no warnings with strictWarnings:true', async () => {
    const result = await compileAndRun(cleanCpp, '', 'cpp', { strictWarnings: true });
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello');
    expect(result.stage).toBe('execution');
    expect(result.error).toBe('');
  });

  test('39. unused variable shows warning in error field but still runs with strictWarnings:true', async () => {
    const result = await compileAndRun(unusedVarCpp, '', 'cpp', { strictWarnings: true });
    expect(result.success).toBe(true);
    expect(result.stage).toBe('execution');
    expect(result.output.trim()).toBe('Hello');
    // Warning text surfaced via -Wall (unused variable warning)
    expect(result.error).toMatch(/unused/i);
  });

  test('40. same unused variable produces no warning with strictWarnings:false', async () => {
    const result = await compileAndRun(unusedVarCpp, '', 'cpp', { strictWarnings: false });
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello');
    expect(result.stage).toBe('execution');
    expect(result.error).toBe('');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// FILE MODE — compileAndRunFile() (run a file saved in the workspace)
// ═════════════════════════════════════════════════════════════════════════════

describe('detectLanguage()', () => {

  test('maps known extensions to languages', () => {
    expect(detectLanguage('Main.java')).toBe('java');
    expect(detectLanguage('script.py')).toBe('python');
    expect(detectLanguage('a.c')).toBe('c');
    expect(detectLanguage('a.cpp')).toBe('cpp');
    expect(detectLanguage('a.cc')).toBe('cpp');
    expect(detectLanguage('a.js')).toBe('javascript');
    expect(detectLanguage('a.ts')).toBe('typescript');
  });

  test('returns null for an unknown extension', () => {
    expect(detectLanguage('notes.txt')).toBeNull();
    expect(detectLanguage('Makefile')).toBeNull();
  });
});

describe('compileAndRunFile() — file mode', () => {

  const fs   = require('fs');
  const os   = require('os');
  const path = require('path');

  let workDir;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'compiler-file-'));
  });

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  /** Write a source file into the working directory and return its path. */
  function writeFile(name, content) {
    const abs = path.join(workDir, name);
    fs.writeFileSync(abs, content, 'utf8');
    return abs;
  }

  test('41. runs a saved Python file', async () => {
    const file = writeFile('hello.py', 'print("Hello, file mode!")');
    const result = await compileAndRunFile(file);

    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hello, file mode!');
    expect(result.stage).toBe('execution');
    expect(result._tempDir).toBeTruthy();
  });

  test('42. a saved Python file can import a sibling module', async () => {
    writeFile('helper.py', 'def value():\n    return 42');
    const file = writeFile('main.py', 'from helper import value\nprint(value())');

    const result = await compileAndRunFile(file);
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('42');
  });

  test('43. a saved C file can include a sibling header', async () => {
    writeFile('greet.h', '#define GREET "hi"');
    const file = writeFile(
      'main.c',
      '#include <stdio.h>\n#include "greet.h"\nint main(){ printf("%s\\n", GREET); return 0; }'
    );

    const result = await compileAndRunFile(file);
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('hi');
  });

  test('44. a saved Java file can use a sibling class', async () => {
    writeFile('Helper.java', 'class Helper { static String greet() { return "hi helper"; } }');
    const file = writeFile(
      'Main.java',
      'public class Main { public static void main(String[] a) { System.out.println(Helper.greet()); } }'
    );

    const result = await compileAndRunFile(file);
    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('hi helper');
  });

  test('45. reads stdin in file mode', async () => {
    const file = writeFile('echo.py', 'name = input()\nprint(f"Hi, {name}!")');
    const result = await compileAndRunFile(file, { stdin: 'Alice' });

    expect(result.success).toBe(true);
    expect(result.output.trim()).toBe('Hi, Alice!');
  });

  test('46. leaves no build artifacts next to the source file', async () => {
    const file = writeFile('main.c', '#include <stdio.h>\nint main(){ printf("x\\n"); return 0; }');
    await compileAndRunFile(file);

    expect(fs.readdirSync(workDir)).toEqual(['main.c']);
  });

  test('47. rejects a file with an unsupported extension', async () => {
    const file = writeFile('notes.txt', 'plain text');
    const result = await compileAndRunFile(file);

    expect(result.success).toBe(false);
    expect(result.stage).toBe('validation');
    expect(result.error).toMatch(/unsupported file type/i);
  });

  test('48. reports a missing file as a validation error', async () => {
    const result = await compileAndRunFile(path.join(workDir, 'ghost.py'));
    expect(result.success).toBe(false);
    expect(result.stage).toBe('validation');
  });

  test('49. surfaces a compile error without leaking absolute paths', async () => {
    const file = writeFile('broken.c', 'int main() { return }');
    const result = await compileAndRunFile(file);

    expect(result.success).toBe(false);
    expect(result.stage).toBe('compilation');
    expect(result.error).toMatch(/error/i);
    expect(result.error).not.toContain(workDir);
  });

  // ── Core dumps ───────────────────────────────────────────────────────────
  // In file mode the child runs with the source file's own directory as its
  // working directory, so a segfaulting program makes the kernel drop
  // `core.<pid>` into the user's workspace. It must be swept away again.
  test('50. removes the core dump a crashing program leaves behind', async () => {
    const file = writeFile('segv.c', 'int main(){ int *p = 0; *p = 1; return 0; }');
    const result = await compileAndRunFile(file);

    expect(result.success).toBe(false);          // the program crashed
    const leftovers = fs.readdirSync(workDir).filter((n) => /^core(\.\d+)*$/.test(n));
    expect(leftovers).toEqual([]);
    expect(fs.readdirSync(workDir)).toEqual(['segv.c']);
  });

  test('51. keeps a user file called "core" that the run did not create', async () => {
    const keep = writeFile('core', 'my own file\n');
    const old  = new Date(Date.now() - 60_000);   // a minute ago
    fs.utimesSync(keep, old, old);

    const file = writeFile('ok.c', 'int main(){ return 0; }');
    await compileAndRunFile(file);

    expect(fs.existsSync(keep)).toBe(true);
    expect(fs.readFileSync(keep, 'utf8')).toBe('my own file\n');
  });
});
