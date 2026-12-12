/* PocketCode sample: C
 *
 * Run it: tap ▶ at the top of the screen. PocketCode compiles it, then runs it.
 * (If it says "No C compiler": in Termux run  pkg install clang)
 *
 * Expected output:
 *   Hi Ana
 *   Hi Ben
 *   Total: 15
 *   Square root of 2: 1.414
 */
#include <math.h>
#include <stdio.h>

static void greet(const char *name) {
    printf("Hi %s\n", name);
}

int main(void) {
    const char *names[] = {"Ana", "Ben"};
    int numbers[] = {1, 2, 3, 4, 5};
    int total = 0;

    for (int i = 0; i < 2; i++) {
        greet(names[i]);
    }
    for (int i = 0; i < 5; i++) {
        total += numbers[i];
    }
    printf("Total: %d\n", total);
    printf("Square root of 2: %.3f\n", sqrt(2.0));
    return 0;
}
