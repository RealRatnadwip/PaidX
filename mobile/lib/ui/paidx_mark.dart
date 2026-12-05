import 'package:flutter/material.dart';

import 'brand_theme.dart';

/// Vector-drawn PaidX square brand mark (`0px` corner radius per `brand/design.md`).
///
/// Pure Flutter widget — compiles cleanly in tests and Web widget previews.
class PaidXMark extends StatelessWidget {
  const PaidXMark({
    super.key,
    this.size = 56,
  });

  final double size;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: const BoxDecoration(
        borderRadius: BorderRadius.zero,
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: <Color>[
            Color(0xFF0062FF),
            Color(0xFF0044EE),
            Color(0xFF001FA6),
          ],
        ),
        boxShadow: <BoxShadow>[
          BoxShadow(
            color: Color(0x4019D9F2),
            blurRadius: 24,
            spreadRadius: 1,
          ),
        ],
      ),
      child: Stack(
        alignment: Alignment.center,
        children: <Widget>[
          Positioned(
            top: size * 0.14,
            right: size * 0.14,
            child: Container(
              width: size * 0.16,
              height: size * 0.16,
              decoration: const BoxDecoration(
                shape: BoxShape.circle,
                color: PaidXColors.cyan,
              ),
            ),
          ),
          Text(
            'PX',
            style: TextStyle(
              color: Colors.white,
              fontWeight: FontWeight.w800,
              fontSize: size * 0.36,
              letterSpacing: -1,
              height: 1,
            ),
          ),
        ],
      ),
    );
  }
}
