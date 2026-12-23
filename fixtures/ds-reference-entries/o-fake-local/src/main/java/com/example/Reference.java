package com.example;
import java.lang.annotation.*;
@Retention(RetentionPolicy.CLASS)
@Target({ElementType.TYPE, ElementType.FIELD, ElementType.METHOD})
public @interface Reference {
  String name() default "";
  String bind() default "";
  String unbind() default "";
  String updated() default "";
}
