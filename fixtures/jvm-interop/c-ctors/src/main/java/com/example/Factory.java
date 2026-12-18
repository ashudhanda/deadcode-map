package com.example;

public class Factory {
    public static void main(String[] args) {
        Gadget g = new Gadget(1, 2);
        Widget w = new Widget(5);
        SubGadget sg = new SubGadget();
        System.out.println(g.hashCode() + w.getSize() + sg.hashCode());
    }
}
